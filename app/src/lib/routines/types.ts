import type { CreateRoutineRequest } from "@/lib/api/generated/model";

/**
 * What a new routine is made from: the API's `CreateRoutineRequest`, less the goal it runs. The
 * owner is whoever is signed in, never a field. `cron` is five cron fields, built by `cronFrom` in
 * `form.ts`, and `conversationId` a conversation the person and the Bot share, or
 * `NEW_CONVERSATION` to start one for it.
 */
export type RoutineInput = Omit<CreateRoutineRequest, "goalId" | "timezone"> & {
  timezone: string;
};
