import { useSyncExternalStore } from "react";

/**
 * An ambient backdrop drawn behind the content panel, under the glass. Purely for fun and kept in
 * this browser only: it is a mood, not a setting anybody needs on another device. "none" is the
 * default and renders nothing at all.
 */
export const BACKDROP_IDS = [
  "none",
  "aurora",
  "ascii-wave",
  "ascii-rain",
  "christmas",
] as const;

export type BackdropId = (typeof BACKDROP_IDS)[number];

/** Slot 1: the scene drawn behind the glass by `<AmbientBackdrop />`. */
export type BackdropScene =
  | "none"
  | "aurora"
  | "ascii-wave"
  | "ascii-rain"
  | "snowfall";

/** Slot 2: the play on the composer's rim, drawn by `<ComposerAtmosphere />`. */
export type ComposerChrome = "none" | "snow-cap" | "aurora-rim" | "ascii-lip";

/** Slot 3: what every Bot wears, drawn inside `<BotOSAvatar />`. */
export type AgentAccessory = "none" | "santa-hat" | "aurora-halo";

/**
 * An atmosphere is three independent slots, each with one renderer. A new mood is a new row here;
 * a new look for one slot is a new case in that slot's renderer, and nothing else has to know.
 */
export type Atmosphere = {
  id: BackdropId;
  name: string;
  description: string;
  backdrop: BackdropScene;
  composerChrome: ComposerChrome;
  agentAccessory: AgentAccessory;
};

export const BACKDROPS: Record<BackdropId, Atmosphere> = {
  none: {
    id: "none",
    name: "None",
    description: "Clean solid canvas.",
    backdrop: "none",
    composerChrome: "none",
    agentAccessory: "none",
  },
  aurora: {
    id: "aurora",
    name: "Ambient hues",
    description:
      "Northern lights behind the glass, with a lit rim on the composer.",
    backdrop: "aurora",
    composerChrome: "aurora-rim",
    agentAccessory: "aurora-halo",
  },
  "ascii-wave": {
    id: "ascii-wave",
    name: "ASCII wave",
    description: "A moving character field in your theme's hue.",
    backdrop: "ascii-wave",
    composerChrome: "ascii-lip",
    agentAccessory: "none",
  },
  "ascii-rain": {
    id: "ascii-rain",
    name: "ASCII drift",
    description: "Falling columns of monospace glyphs.",
    backdrop: "ascii-rain",
    composerChrome: "ascii-lip",
    agentAccessory: "none",
  },
  christmas: {
    id: "christmas",
    name: "Winter snowfall",
    description: "Falling snow, a snowy composer, and hats for every Bot.",
    backdrop: "snowfall",
    composerChrome: "snow-cap",
    agentAccessory: "santa-hat",
  },
};

const STORAGE_KEY = "botos.ambient-backdrop";
const CHANGE_EVENT = "botos:ambient-backdrop";
const DEFAULT: BackdropId = "none";

export function isBackdropId(value: unknown): value is BackdropId {
  return BACKDROP_IDS.some((id) => id === value);
}

function read(): BackdropId {
  if (typeof window === "undefined") return DEFAULT;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return isBackdropId(raw) ? raw : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

function subscribe(listener: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, listener);
  };
}

/** Holds the pick for this visit when localStorage refuses it (private mode, quota). */
let memoryFallback: BackdropId | null = null;

export function saveBackdrop(id: BackdropId): void {
  if (typeof window === "undefined") return;
  try {
    if (id === DEFAULT) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, id);
    memoryFallback = null;
  } catch {
    memoryFallback = id;
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function snapshot(): BackdropId {
  return memoryFallback ?? read();
}

export function useBackdrop(): BackdropId {
  return useSyncExternalStore(subscribe, snapshot, () => DEFAULT);
}

/** The picked atmosphere with all three slots. */
export function useAtmosphere(): Atmosphere {
  return BACKDROPS[useBackdrop()];
}
