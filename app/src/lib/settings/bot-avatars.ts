import { useSyncExternalStore } from "react";

export type BotAvatarDesign = {
  shape: "squircle" | "dome" | "hexagon" | "diamond" | "cloud" | "circle";
  color:
    | "cream"
    | "mint"
    | "apricot"
    | "lilac"
    | "sky"
    | "butter"
    | "coral"
    | "ink";
  finish: "matte-3d" | "liquid-glass";
  eyewear: "none" | "shades" | "round-glasses";
  topper: "none" | "tuft" | "antenna" | "headphones";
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
]);

const VALID_FINISHES = new Set<BotAvatarDesign["finish"]>([
  "matte-3d",
  "liquid-glass",
]);

const VALID_EYEWEAR = new Set<BotAvatarDesign["eyewear"]>([
  "none",
  "shades",
  "round-glasses",
]);

const VALID_TOPPERS = new Set<BotAvatarDesign["topper"]>([
  "none",
  "tuft",
  "antenna",
  "headphones",
]);

type BotAvatarStyleMap = Record<string, BotAvatarDesign>;

const EMPTY_STYLES: BotAvatarStyleMap = {};
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedStyles: BotAvatarStyleMap = EMPTY_STYLES;

function isValidDesign(value: unknown): value is BotAvatarDesign {
  if (!value || typeof value !== "object") {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    typeof v.shape === "string" &&
    VALID_SHAPES.has(v.shape as BotAvatarDesign["shape"]) &&
    typeof v.color === "string" &&
    VALID_COLORS.has(v.color as BotAvatarDesign["color"]) &&
    typeof v.finish === "string" &&
    VALID_FINISHES.has(v.finish as BotAvatarDesign["finish"]) &&
    typeof v.eyewear === "string" &&
    VALID_EYEWEAR.has(v.eyewear as BotAvatarDesign["eyewear"]) &&
    typeof v.topper === "string" &&
    VALID_TOPPERS.has(v.topper as BotAvatarDesign["topper"])
  );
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
      if (id && isValidDesign(design)) {
        next[id] = design;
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
