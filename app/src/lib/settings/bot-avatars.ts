import { useSyncExternalStore } from "react";

export type BotAvatarDesign = {
  shape:
    | "squircle"
    | "dome"
    | "hexagon"
    | "diamond"
    | "cloud"
    | "circle"
    | "galet"
    | "triangle"
    | "goutte"
    | "capsule"
    | "star"
    | "clover"
    | "x-mark"
    | "candle";
  color:
    | "cream"
    | "mint"
    | "apricot"
    | "lilac"
    | "sky"
    | "butter"
    | "coral"
    | "ink"
    | "bull"
    | "bear"
    | "cobalt"
    | "amber"
    | "magenta"
    | "violet"
    | "teal"
    | "slate";
  /** Two finishes only: soft-lit `3D` clay and solid `Flat`. */
  finish: "matte-3d" | "flat";
  eyewear:
    | "none"
    | "shades"
    | "round-glasses"
    | "square-glasses"
    | "visor"
    | "dollar-glasses";
  topper:
    | "none"
    | "beanie"
    | "crown"
    | "halo"
    | "sprout"
    | "headphones"
    | "tuft"
    | "antenna";
};

export const DEFAULT_BOT_AVATAR_DESIGN: BotAvatarDesign = {
  shape: "squircle",
  color: "sky",
  finish: "matte-3d",
  eyewear: "none",
  topper: "none",
};

const STORAGE_KEY = "botos.bot.avatars.v1";

const VALID_SHAPES = new Set<BotAvatarDesign["shape"]>([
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
]);

const VALID_COLORS = new Set<BotAvatarDesign["color"]>([
  "cream",
  "mint",
  "apricot",
  "lilac",
  "sky",
  "butter",
  "coral",
  "ink",
  "bull",
  "bear",
  "cobalt",
  "amber",
  "magenta",
  "violet",
  "teal",
  "slate",
]);

const VALID_EYEWEAR = new Set<BotAvatarDesign["eyewear"]>([
  "none",
  "shades",
  "round-glasses",
  "square-glasses",
  "visor",
  "dollar-glasses",
]);

const VALID_TOPPERS = new Set<BotAvatarDesign["topper"]>([
  "none",
  "beanie",
  "crown",
  "halo",
  "sprout",
  "headphones",
  "tuft",
  "antenna",
]);

type BotAvatarStyleMap = Record<string, BotAvatarDesign>;

const EMPTY_STYLES: BotAvatarStyleMap = {};
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedStyles: BotAvatarStyleMap = EMPTY_STYLES;

/**
 * Saved finish -> one of the two finishes. `"flat"` stays flat; `"matte-3d"`, the retired
 * `"liquid-glass"` and anything missing or unknown become `"matte-3d"`, so older saves keep
 * their bot instead of being dropped.
 */
export function normalizeBotAvatarFinish(
  value: unknown,
): BotAvatarDesign["finish"] {
  return value === "flat" ? "flat" : "matte-3d";
}

/** A stored design, normalized, or `undefined` when its shape, colour or apparel is unknown. */
function parseDesign(value: unknown): BotAvatarDesign | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const v = value as Record<string, unknown>;
  const valid =
    typeof v.shape === "string" &&
    VALID_SHAPES.has(v.shape as BotAvatarDesign["shape"]) &&
    typeof v.color === "string" &&
    VALID_COLORS.has(v.color as BotAvatarDesign["color"]) &&
    typeof v.eyewear === "string" &&
    VALID_EYEWEAR.has(v.eyewear as BotAvatarDesign["eyewear"]) &&
    typeof v.topper === "string" &&
    VALID_TOPPERS.has(v.topper as BotAvatarDesign["topper"]);
  if (!valid) {
    return undefined;
  }
  return {
    shape: v.shape as BotAvatarDesign["shape"],
    color: v.color as BotAvatarDesign["color"],
    finish: normalizeBotAvatarFinish(v.finish),
    eyewear: v.eyewear as BotAvatarDesign["eyewear"],
    topper: v.topper as BotAvatarDesign["topper"],
  };
}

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
      const clean = id ? parseDesign(design) : undefined;
      if (clean) {
        next[id] = clean;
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
    [botId]: { ...design, finish: normalizeBotAvatarFinish(design.finish) },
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
