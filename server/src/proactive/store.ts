import type { Database } from "../db/client";
import { createPingStore } from "./ping";
import { createProactiveRunsStore } from "./store-runs";
import { createProactiveSettingsStore } from "./store-settings";
import { createProactiveSuggestionsStore } from "./store-suggestions";

export {
  PROACTIVE_LEDGER_DAYS,
  PROACTIVE_RUN_KIND,
  type ProactiveRunRow,
  STOPPED_BEFORE_FINISHING,
  unreachedApps,
  unreachedError,
} from "./store-runs";
export type {
  NewSuggestion,
  PriorItems,
  ProactiveRead,
} from "./store-suggestions";

/** Unified facade combining proactive settings, run ledger, suggestions, and ping stores. */
export function createProactiveStore(database: Database) {
  return {
    ...createProactiveSettingsStore(database),
    ...createProactiveRunsStore(database),
    ...createProactiveSuggestionsStore(database),
    pings: createPingStore(database),
  };
}

export type ProactiveStore = ReturnType<typeof createProactiveStore>;
