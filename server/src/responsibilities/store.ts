import type { Database } from "../db/client";
import { createResponsibilityGoalsStore } from "./store-goals";
import type { ResponsibilityTargetResolver } from "./store-helpers";
import { createResponsibilityRunsStore } from "./store-runs";
import type { ResponsibilityStore } from "./types";

export type { ResponsibilityTargetResolver } from "./store-helpers";

export function createResponsibilityStore(
  database: Database,
  options: { resolveTarget: ResponsibilityTargetResolver },
): ResponsibilityStore {
  return {
    ...createResponsibilityGoalsStore(database, options),
    ...createResponsibilityRunsStore(database, options),
  };
}
