import {
  type BotAvatarGlasses,
  type BotAvatarHat,
  type BotAvatarType,
  botAvatarPalette,
  botAvatarTypes,
} from "bot-avatars";
import { useMemo, useSyncExternalStore } from "react";

export type BotAvatarFinish = "plastic" | "fabric";

/** A Bot's look, as drawn by `bot-avatars`. Saved per Bot in `localStorage`. */
export type BotAvatarDesign = {
  shape: BotAvatarType;
  /** Body colour, a hex string. */
  color: string;
  shading: BotAvatarFinish;
  hat: BotAvatarHat;
  glasses: BotAvatarGlasses;
  headphones: boolean;
  bowTie: boolean;
};

/** The eighteen body shapes, in the library's own order. */
export const BOT_AVATAR_SHAPES: readonly BotAvatarType[] = botAvatarTypes;

/** The curated body palette: crisp, vivid, and one neutral at each end. */
export const BOT_AVATAR_COLORS = [
  { id: "white", label: "White", hex: "#f4f4f5" },
  { id: "caramel", label: "Caramel", hex: "#c0824f" },
  { id: "coral", label: "Coral", hex: "#f2545b" },
  { id: "tangerine", label: "Tangerine", hex: "#ff8a3d" },
  { id: "amber", label: "Amber", hex: "#fbbf24" },
  { id: "emerald", label: "Emerald", hex: "#10b981" },
  { id: "mint", label: "Mint", hex: "#2dd4bf" },
  { id: "sky", label: "Sky", hex: "#38bdf8" },
  { id: "violet", label: "Violet", hex: "#8b5cf6" },
  { id: "pink", label: "Pink", hex: "#ec4899" },
  { id: "slate", label: "Slate", hex: "#64748b" },
] as const;

/** The festive hat's felt, worn by every Bot while the Christmas backdrop is on. */
export const FESTIVE_HAT_COLOR = "#dc2626";

const PALETTE_HEX = Object.fromEntries(
  BOT_AVATAR_COLORS.map((c) => [c.id, c.hex]),
) as Record<(typeof BOT_AVATAR_COLORS)[number]["id"], string>;

/** Seeded Bots draw from the vivid middle of the palette, never the neutrals. */
const SEED_COLORS = BOT_AVATAR_COLORS.filter(
  (c) => c.id !== "white" && c.id !== "slate",
).map((c) => c.hex);

export const DEFAULT_BOT_AVATAR_DESIGN: BotAvatarDesign = {
  shape: "square",
  color: PALETTE_HEX.sky,
  shading: "plastic",
  hat: "none",
  glasses: "none",
  headphones: false,
  bowTie: false,
};

const STORAGE_KEY = "botos.bot.avatars.v1";

const SHAPES = new Set<string>(botAvatarTypes);
const HATS = new Set<string>(["none", "beret", "beanie", "party", "crown"]);
const GLASSES = new Set<string>(["none", "round", "square", "shades"]);
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/* The SVG avatars' vocabulary (`botos-avatars`), read back from entries saved before the move. */
const LEGACY_SHAPES: Record<string, BotAvatarType> = {
  squircle: "square",
  dome: "blob",
  diamond: "star",
  capsule: "pill",
};
const LEGACY_COLORS: Record<string, string> = {
  cream: PALETTE_HEX.white,
  mint: PALETTE_HEX.mint,
  apricot: PALETTE_HEX.tangerine,
  lilac: PALETTE_HEX.violet,
  sky: PALETTE_HEX.sky,
  butter: PALETTE_HEX.amber,
  coral: PALETTE_HEX.coral,
  ink: PALETTE_HEX.slate,
};
const LEGACY_FINISHES: Record<string, BotAvatarFinish> = {
  "matte-3d": "plastic",
  "liquid-glass": "fabric",
};
const LEGACY_EYEWEAR: Record<string, BotAvatarGlasses> = {
  none: "none",
  shades: "shades",
  "round-glasses": "round",
};

function pick<T extends string>(
  value: unknown,
  valid: Set<string>,
  fallback: T,
): T {
  return typeof value === "string" && valid.has(value)
    ? (value as T)
    : fallback;
}

/**
 * Reads a saved design in either vocabulary — the current one, or the SVG avatars' (`squircle`,
 * `matte-3d`, `round-glasses`, `cream`, …) — and returns it in the current one. Anything without a
 * recognisable shape is not a design.
 */
export function normalizeBotAvatarDesign(
  value: unknown,
): BotAvatarDesign | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const v = value as Record<string, unknown>;
  const rawShape = typeof v.shape === "string" ? v.shape : "";
  const shape: BotAvatarType | undefined = SHAPES.has(rawShape)
    ? (rawShape as BotAvatarType)
    : LEGACY_SHAPES[rawShape];
  if (!shape) {
    return undefined;
  }

  const rawColor = typeof v.color === "string" ? v.color : "";
  const color = HEX.test(rawColor)
    ? rawColor.toLowerCase()
    : (LEGACY_COLORS[rawColor] ?? botAvatarPalette[shape]);

  const shading: BotAvatarFinish =
    v.shading === "plastic" || v.shading === "fabric"
      ? v.shading
      : (LEGACY_FINISHES[String(v.finish)] ?? "plastic");

  const glasses =
    typeof v.glasses === "string"
      ? pick<BotAvatarGlasses>(v.glasses, GLASSES, "none")
      : (LEGACY_EYEWEAR[String(v.eyewear)] ?? "none");

  return {
    shape,
    color,
    shading,
    // Tufts and antennae have no counterpart; they become a bare head.
    hat: pick<BotAvatarHat>(v.hat, HATS, "none"),
    glasses,
    headphones:
      typeof v.headphones === "boolean"
        ? v.headphones
        : v.topper === "headphones",
    bowTie: v.bowTie === true,
  };
}

/** FNV-1a, 32-bit: small, stable across runtimes, and well spread for short ids. */
function hashSeed(seed: string): number {
  // Some callers hand over a Bot whose seed has not loaded yet; it hashes as the empty seed.
  const text = typeof seed === "string" ? seed : "";
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A 0–1 number from a seed, so sibling avatars blink and glance out of step. */
export function botAvatarSeedNumber(seed: string): number {
  return (hashSeed(`${seed}:motion`) % 10_000) / 10_000;
}

/** The look a Bot has before anyone styles it: a shape and a colour picked by its seed. */
export function defaultBotAvatarDesign(seed: string): BotAvatarDesign {
  const h = hashSeed(seed);
  const shape =
    botAvatarTypes[h % botAvatarTypes.length] ??
    DEFAULT_BOT_AVATAR_DESIGN.shape;
  const color =
    SEED_COLORS[Math.floor(h / botAvatarTypes.length) % SEED_COLORS.length] ??
    botAvatarPalette[shape];
  return { ...DEFAULT_BOT_AVATAR_DESIGN, shape, color };
}

type BotAvatarStyleMap = Record<string, BotAvatarDesign>;

const EMPTY_STYLES: BotAvatarStyleMap = {};
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedStyles: BotAvatarStyleMap = EMPTY_STYLES;

function readStyles(): BotAvatarStyleMap {
  if (typeof window === "undefined") {
    return EMPTY_STYLES;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) {
      return cachedStyles;
    }
    cachedRaw = raw;
    if (!raw) {
      cachedStyles = EMPTY_STYLES;
      return cachedStyles;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      cachedStyles = EMPTY_STYLES;
      return cachedStyles;
    }
    const next: BotAvatarStyleMap = {};
    for (const [id, design] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      const normalized = id ? normalizeBotAvatarDesign(design) : undefined;
      if (normalized) {
        next[id] = normalized;
      }
    }
    cachedStyles = next;
    return cachedStyles;
  } catch {
    cachedStyles = EMPTY_STYLES;
    return cachedStyles;
  }
}

function getServerSnapshot(): BotAvatarStyleMap {
  return EMPTY_STYLES;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      cachedRaw = undefined;
      listener();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function getBotAvatarStyle(botId: string): BotAvatarDesign | undefined {
  if (!botId) {
    return undefined;
  }
  return readStyles()[botId];
}

/** The design a Bot is drawn with: its saved one, or the one its seed picks. */
export function resolveBotAvatarDesign(seed: string): BotAvatarDesign {
  return getBotAvatarStyle(seed) ?? defaultBotAvatarDesign(seed);
}

export function saveBotAvatarStyle(
  botId: string,
  design: BotAvatarDesign,
): void {
  if (!botId || typeof window === "undefined") {
    return;
  }
  const current = readStyles();
  const next: BotAvatarStyleMap = {
    ...current,
    [botId]: { ...design },
  };
  const raw = JSON.stringify(next);
  cachedRaw = raw;
  cachedStyles = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Ignore storage quota / private mode failures.
  }
  for (const listener of listeners) {
    listener();
  }
}

export function useBotAvatarStyle(
  botId: string | undefined,
): BotAvatarDesign | undefined {
  const styles = useSyncExternalStore(subscribe, readStyles, getServerSnapshot);
  return botId ? styles[botId] : undefined;
}

/** `resolveBotAvatarDesign`, kept current as the person restyles the Bot. */
export function useBotAvatarDesign(seed: string): BotAvatarDesign {
  const saved = useBotAvatarStyle(seed);
  const derived = useMemo(() => defaultBotAvatarDesign(seed), [seed]);
  return saved ?? derived;
}
