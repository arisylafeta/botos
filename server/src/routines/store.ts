import type { Database } from "../db/client";
import { createRoutineCrudStore } from "./store-crud";
import { createRoutineSweepStore } from "./store-sweep";
import type { RoutineStore } from "./types";

export {
  MAX_ENABLED_ROUTINES,
  MAX_INSTRUCTION_CODE_POINTS,
  MAX_RUN_ERROR,
  MAX_TITLE_CODE_POINTS,
  NO_SHARED_CHANNEL,
  type Routine,
  type RoutineInput,
  RoutineNotFoundError,
  type RoutinePatch,
  type RoutineRefusalCode,
  RoutineRefusedError,
  type RoutineRunContext,
  type RoutineRunOutcome,
  type RoutineRunSummary,
  type RoutineStore,
  type RoutineSummary,
} from "./types";

export function createRoutineStore(database: Database): RoutineStore {
  return {
    ...createRoutineCrudStore(database),
    ...createRoutineSweepStore(database),
  };
}
