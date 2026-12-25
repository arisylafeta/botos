import { useSyncExternalStore } from "react";
import {
  BUILT_IN_IDS,
  BUILT_IN_THEME_PACKS,
  findBuiltInPack,
  LEGACY_THEME_ID_MAP,
} from "./built-in";
import {
  type BotOSThemePack,
  compileThemePackCss,
  validateThemePack,
} from "./schema";

/*
 * The theme pack drawn in this browser. Kept locally, like the ambient backdrop: it is a mood, and
 * a pack a person built lives where they built it (Export / Import moves it between devices).
 *
 * With no pack active BotOS draws its standard palette or the classic skin from `useSkinId()`. With
 * one active, its compiled tokens go into `<style id="botos-theme-pack-style">` at the end of
 * `<head>`, and the same CSS is cached for `index.html` to inject before the first paint.
 */

export const ACTIVE_KEY = "botos.theme-pack.active.v1";
export const CUSTOM_KEY = "botos.theme-pack.custom.v1";
export const MOTION_KEY = "botos.theme-pack.motion.v1";
export const CALM_CHAT_KEY = "botos.theme-pack.calm-chat.v1";
export const BOOT_CSS_KEY = "botos.theme-pack.boot-css.v1";
export const STYLE_ELEMENT_ID = "botos-theme-pack-style";

export const MOTION_LEVELS = ["off", "subtle", "vivid"] as const;
export type MotionLevel = (typeof MOTION_LEVELS)[number];
export const DEFAULT_MOTION: MotionLevel = "subtle";
export const DEFAULT_CALM_CHAT = false;

/**
 * How much of a pack's `intensity` each motion level draws. Subtle is a whisper behind the chat;
 * Vivid is the full, expressive pack.
 */
export const MOTION_SCALE: Record<MotionLevel, number> = {
  off: 0,
  subtle: 0.35,
  vivid: 0.95,
};

export type ThemePackState = {
  activePackId: string | null;
  customPacks: readonly BotOSThemePack[];
  motionLevel: MotionLevel;
  calmChatBackdrop: boolean;
};

/* ── Pure helpers (tested without a DOM) ───────────────────────────────────────────────────────── */

/** Add `pack`, or replace the custom pack with its id. */
export function upsertCustomPack(
  list: readonly BotOSThemePack[],
  pack: BotOSThemePack,
): BotOSThemePack[] {
  const index = list.findIndex((p) => p.id === pack.id);
  if (index === -1) return [...list, pack];
  const next = [...list];
  next[index] = pack;
  return next;
}

export function removeCustomPack(
  list: readonly BotOSThemePack[],
  id: string,
): BotOSThemePack[] {
  return list.filter((p) => p.id !== id);
}

/** Read the stored list, dropping anything that no longer passes the schema. */
export function parseCustomPacks(raw: string | null): BotOSThemePack[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: BotOSThemePack[] = [];
  for (const item of data) {
    const result = validateThemePack(item);
    if (result.ok && !BUILT_IN_IDS.has(result.pack.id)) {
      if (!out.some((p) => p.id === result.pack.id)) out.push(result.pack);
    }
  }
  return out;
}

export function parseMotionLevel(raw: string | null): MotionLevel {
  return MOTION_LEVELS.find((level) => level === raw) ?? DEFAULT_MOTION;
}

export function parseCalmChatBackdrop(raw: string | null): boolean {
  if (raw === "false") return false;
  if (raw === "true") return true;
  return DEFAULT_CALM_CHAT;
}

export function resolvePack(
  id: string | null,
  customPacks: readonly BotOSThemePack[],
): BotOSThemePack | null {
  if (!id) return null;
  return findBuiltInPack(id) ?? customPacks.find((p) => p.id === id) ?? null;
}

/** A slug from a name, made unique against built-ins and the other custom packs. */
export function uniquePackId(
  wanted: string,
  customPacks: readonly BotOSThemePack[],
  keep?: string,
): string {
  const base =
    wanted
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "custom-theme";
  const taken = (id: string) =>
    id !== keep &&
    (BUILT_IN_IDS.has(id) || customPacks.some((p) => p.id === id));
  if (!taken(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const id = `${base}-${n}`;
    if (!taken(id)) return id;
  }
  return `${base}-${Date.now().toString(36)}`.slice(0, 48);
}

/* ── Browser state ─────────────────────────────────────────────────────────────────────────────── */

const hasWindow = typeof window !== "undefined";

function getItem(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setItem(key: string, value: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Private mode or quota: the choice still holds for this visit.
  }
}

/** Resolve a stored pack ID, migrating retired built-in IDs to their canonical replacement. */
export function resolveActivePackId(
  storedId: string | null,
  customPacks: readonly BotOSThemePack[],
): string | null {
  if (!storedId) return null;
  const canonicalId = LEGACY_THEME_ID_MAP[storedId] ?? storedId;
  return resolvePack(canonicalId, customPacks) ? canonicalId : null;
}

export function readState(): ThemePackState {
  const customPacks = parseCustomPacks(getItem(CUSTOM_KEY));
  const storedActive = getItem(ACTIVE_KEY);
  const activePackId = resolveActivePackId(storedActive, customPacks);
  if (storedActive && activePackId && activePackId !== storedActive) {
    setItem(ACTIVE_KEY, activePackId);
    const migrated = resolvePack(activePackId, customPacks);
    if (migrated) setItem(BOOT_CSS_KEY, compileThemePackCss(migrated));
  }
  return {
    activePackId,
    customPacks,
    motionLevel: parseMotionLevel(getItem(MOTION_KEY)),
    calmChatBackdrop: parseCalmChatBackdrop(getItem(CALM_CHAT_KEY)),
  };
}

let state: ThemePackState = readState();
const listeners = new Set<() => void>();

function commit(next: ThemePackState) {
  state = next;
  applyActiveThemePack();
  for (const listener of listeners) listener();
}

/**
 * Draw the active pack (or remove it) and cache its CSS for the next pre-paint. Idempotent: the
 * root calls it on boot and every change calls it again. The element is moved to the end of
 * `<head>` each time, so it follows any stylesheet Vite injected after the boot script ran.
 */
export function applyActiveThemePack() {
  const pack = resolvePack(state.activePackId, state.customPacks);
  const css = pack ? compileThemePackCss(pack) : null;
  setItem(BOOT_CSS_KEY, css);
  if (typeof document === "undefined") return;
  const existing = document.getElementById(STYLE_ELEMENT_ID);
  if (!css) {
    existing?.remove();
    return;
  }
  const el = existing ?? document.createElement("style");
  el.id = STYLE_ELEMENT_ID;
  if (el.textContent !== css) el.textContent = css;
  if (document.head.lastElementChild !== el) document.head.appendChild(el);
}

export function getThemePackState(): ThemePackState {
  return state;
}

export function setActivePack(id: string | null) {
  const valid = resolveActivePackId(id, state.customPacks);
  setItem(ACTIVE_KEY, valid);
  commit({ ...state, activePackId: valid });
}

export function setMotionLevel(level: MotionLevel) {
  setItem(MOTION_KEY, level === DEFAULT_MOTION ? null : level);
  commit({ ...state, motionLevel: level });
}

export function setCalmChatBackdrop(calm: boolean) {
  setItem(CALM_CHAT_KEY, calm === DEFAULT_CALM_CHAT ? null : String(calm));
  commit({ ...state, calmChatBackdrop: calm });
}

/** Save (add or replace) a custom pack. Refuses a built-in's id so a copy never shadows it. */
export function saveCustomPack(pack: BotOSThemePack): BotOSThemePack {
  const result = validateThemePack(pack);
  if (!result.ok) throw new Error(result.error);
  const safe = BUILT_IN_IDS.has(result.pack.id)
    ? { ...result.pack, id: uniquePackId(result.pack.id, state.customPacks) }
    : result.pack;
  const customPacks = upsertCustomPack(state.customPacks, safe);
  setItem(CUSTOM_KEY, JSON.stringify(customPacks));
  commit({ ...state, customPacks });
  return safe;
}

export function deleteCustomPack(id: string) {
  const customPacks = removeCustomPack(state.customPacks, id);
  setItem(CUSTOM_KEY, JSON.stringify(customPacks));
  const activePackId = state.activePackId === id ? null : state.activePackId;
  setItem(ACTIVE_KEY, activePackId);
  commit({ ...state, customPacks, activePackId });
}

/** Another tab changed a pack: follow it so two windows never disagree. */
function onStorage(event: StorageEvent) {
  if (
    event.key === ACTIVE_KEY ||
    event.key === CUSTOM_KEY ||
    event.key === MOTION_KEY ||
    event.key === CALM_CHAT_KEY
  ) {
    commit(readState());
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1 && hasWindow) {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && hasWindow) {
      window.removeEventListener("storage", onStorage);
    }
  };
}

const SERVER_STATE: ThemePackState = {
  activePackId: null,
  customPacks: [],
  motionLevel: DEFAULT_MOTION,
  calmChatBackdrop: DEFAULT_CALM_CHAT,
};

export function useThemePackState(): ThemePackState {
  return useSyncExternalStore(subscribe, getThemePackState, () => SERVER_STATE);
}

export function useActiveThemePack(): BotOSThemePack | null {
  const { activePackId, customPacks } = useThemePackState();
  return resolvePack(activePackId, customPacks);
}

export function useMotionLevel(): MotionLevel {
  return useThemePackState().motionLevel;
}

export function useCalmChatBackdrop(): boolean {
  return useThemePackState().calmChatBackdrop;
}

export { BUILT_IN_THEME_PACKS };
