import { useSyncExternalStore } from "react";
import type { ConversationModel } from "@/lib/models/queries";

/**
 * A Bot's preferred model, picked in the New Bot sheet.
 *
 * The create API takes no model (a model is chosen per conversation), so the pick is kept in this
 * browser, as Bot avatar designs are (`bot-avatars.ts`), and seeds the model picker of every new
 * conversation with that Bot. A pick the catalogue no longer offers falls back to the default there
 * (`shownPick`).
 */
const STORAGE_KEY = "botos.bot.models.v1";

type BotModelMap = Record<string, ConversationModel>;

const EMPTY: BotModelMap = {};
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: BotModelMap = EMPTY;

function isPick(value: unknown): value is ConversationModel {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    (v.model === null || typeof v.model === "string") &&
    (v.effort === null || typeof v.effort === "string")
  );
}

function read(): BotModelMap {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cached;
    cachedRaw = raw;
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      cached = EMPTY;
      return cached;
    }
    const next: BotModelMap = {};
    for (const [id, pick] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (id && isPick(pick))
        next[id] = { model: pick.model, effort: pick.effort };
    }
    cached = next;
    return cached;
  } catch {
    cached = EMPTY;
    return cached;
  }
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

/** Remember `pick` as `botId`'s model. A default pick (null model) clears it. */
export function saveBotModel(botId: string, pick: ConversationModel): void {
  if (!botId || typeof window === "undefined") return;
  const next: BotModelMap = { ...read() };
  if (pick.model === null) delete next[botId];
  else next[botId] = { model: pick.model, effort: pick.effort };
  const raw = JSON.stringify(next);
  cachedRaw = raw;
  cached = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, raw);
  } catch {
    // Ignore storage quota / private mode failures.
  }
  for (const listener of listeners) listener();
}

export function useBotModel(
  botId: string | undefined,
): ConversationModel | undefined {
  const picks = useSyncExternalStore(subscribe, read, () => EMPTY);
  return botId ? picks[botId] : undefined;
}
