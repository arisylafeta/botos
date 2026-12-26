import { untitledLine } from "@openbot/shared/conversation-title";
import type { HeadlessWaiting } from "@openbot/toolkit/headless-tools";
import { oneLine } from "../channels/text";
import type { Database } from "../db/client";
import type { routines } from "../db/schema";
import { nextOccurrence, ScheduleRefusedError } from "./schedule";

export const SWEEP_ID = "routines";

export class RoutineNotFoundError extends Error {
  constructor(message = "That routine does not exist.") {
    super(message);
    this.name = "RoutineNotFoundError";
  }
}

export type RoutineRefusalCode =
  | "goal_not_found"
  | "goal_complete"
  | "unknown_timezone";

export class RoutineRefusedError extends Error {
  readonly code?: RoutineRefusalCode;
  constructor(message: string, code?: RoutineRefusalCode) {
    super(message);
    this.name = "RoutineRefusedError";
    this.code = code;
  }
}

export const MAX_ENABLED_ROUTINES = 20;
export const MAX_INSTRUCTION_CODE_POINTS = 2000;
export const MAX_TITLE_CODE_POINTS = 100;
export const MAX_RUN_ERROR = 400;
export const FAILURE_SCAN_LIMIT = 20;
export const MAX_NAMED_CHANNELS = 5;
const MAX_TITLE_GRAPHEMES = 60;

export const NO_SHARED_CHANNEL =
  "I can only post into a conversation you and I are both in.";
export const NO_CHANNEL_AT_ALL =
  "We have no conversation for me to post into. Start one and ask again.";
export const INSTRUCTION_EMPTY = "A routine needs an instruction to carry out.";
export const INSTRUCTION_TOO_LONG = `An instruction can be at most ${MAX_INSTRUCTION_CODE_POINTS} characters.`;
export const TITLE_TOO_LONG = `A routine's title can be at most ${MAX_TITLE_CODE_POINTS} characters.`;
export const TOO_MANY_ENABLED = `You already have ${MAX_ENABLED_ROUTINES} routines switched on. Switch one off before adding another.`;

export type RoutineRunOutcome = "succeeded" | "failed" | "skipped" | "waiting";
export type RoutineRow = typeof routines.$inferSelect;
export type RoutineTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];

export type Routine = {
  id: string;
  ownerUserId: string;
  agentId: string;
  channelId: string;
  instruction: string;
  title: string | null;
  goalId: string | null;
  cron: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: Date;
  lastRunAt: Date | null;
  createdAt: Date;
};

export type RoutineSummary = {
  id: string;
  agentId: string;
  instruction: string;
  title: string | null;
  schedule: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: Date;
  channelId: string;
  channelName: string | null;
  channelTitle: string | null;
  channelDeleted: boolean;
  lastRun: { status: RoutineRunOutcome | null; finishedAt: Date | null } | null;
  goalId: string | null;
};

export type RoutineInput = {
  ownerUserId: string;
  agentId: string;
  channelId?: string;
  threadId?: string;
  instruction: string;
  title?: string;
  goalId?: string;
  cron: string;
  timezone?: string;
};

export type RoutineRunContext = {
  source?: "schedule" | "run_now" | "trigger";
  routineId: string;
  ownerUserId: string;
  agentId: string;
  channelId: string;
  instruction: string;
  enabled?: boolean;
};

export type RoutineRunSummary = {
  id: string;
  status: RoutineRunOutcome | null;
  startedAt: Date;
  finishedAt: Date | null;
  error: string | null;
  source: "schedule" | "run_now" | "trigger";
};

export type RoutinePatch = Partial<{
  instruction: string;
  title: string;
  goalId: string;
  cron: string;
  timezone: string;
  channelId: string;
  enabled: boolean;
}>;

export type RoutineStore = {
  create(input: RoutineInput): Promise<Routine>;
  conversationFor(
    ownerUserId: string,
    agentId: string,
    wanted: { channelId?: string; threadId?: string },
  ): Promise<string>;
  listFor(ownerUserId: string): Promise<RoutineSummary[]>;
  update(
    ownerUserId: string,
    id: string,
    patch: RoutinePatch,
  ): Promise<Routine>;
  remove(ownerUserId: string, id: string): Promise<void>;
  linkGoal(
    ownerUserId: string,
    agentId: string,
    routineId: string,
    goalId: string,
  ): Promise<boolean>;
  setEnabled(ownerUserId: string, id: string, enabled: boolean): Promise<void>;
  startManualRun(ownerUserId: string, id: string): Promise<{ runId: string }>;
  listRuns(
    ownerUserId: string,
    id: string,
    limit?: number,
  ): Promise<RoutineRunSummary[]>;
  dueRoutines(limit: number): Promise<{ id: string; nextRunAt: Date }[]>;
  advanceNextRun(id: string, from: Date, computeFrom?: Date): Promise<boolean>;
  insertRun(routineId: string): Promise<{ runId: string }>;
  runContext(runId: string): Promise<RoutineRunContext | null>;
  routineForFiring(
    id: string,
  ): Promise<{ id: string; enabled: boolean } | null>;
  finishRun(
    runId: string,
    status: RoutineRunOutcome,
    error?: string,
    waiting?: HeadlessWaiting,
  ): Promise<void>;
  reapAbandonedRuns(olderThanMs: number, error: string): Promise<number>;
  recordSweep(owner: string): Promise<void>;
  lastSweptAt(): Promise<Date | null>;
  markUnschedulable(id: string, reason: string): Promise<void>;
  consecutiveFailures(routineId: string): Promise<number>;
};

export type ConversationCandidate = {
  id: string;
  summary: string | null;
  opening: string | null;
  lastMessage: string | null;
};

export function toRoutine(row: RoutineRow): Routine {
  return {
    id: row.id,
    ownerUserId: row.ownerUserId,
    agentId: row.agentId,
    channelId: row.channelId,
    instruction: row.instruction,
    title: row.title,
    goalId: row.goalId,
    cron: row.cron,
    timezone: row.timezone,
    enabled: row.enabled,
    nextRunAt: row.nextRunAt,
    lastRunAt: row.lastRunAt,
    createdAt: row.createdAt,
  };
}

export function validInstruction(instruction: string): string {
  const trimmed = instruction.trim();
  if (trimmed.length === 0) throw new RoutineRefusedError(INSTRUCTION_EMPTY);
  if (Array.from(trimmed).length > MAX_INSTRUCTION_CODE_POINTS) {
    throw new RoutineRefusedError(INSTRUCTION_TOO_LONG);
  }
  return trimmed;
}

export function validTitle(title: string | undefined): string | null {
  const line = title?.replace(/\s+/g, " ").trim() ?? "";
  if (line.length === 0) return null;
  if (Array.from(line).length > MAX_TITLE_CODE_POINTS) {
    throw new RoutineRefusedError(TITLE_TOO_LONG);
  }
  return line;
}

export function nextRunFor(cron: string, timezone: string, after: Date): Date {
  try {
    return nextOccurrence(cron, timezone, after);
  } catch (error) {
    if (error instanceof ScheduleRefusedError) {
      throw new RoutineRefusedError(
        error.message,
        error.code === "unknown_timezone" ? "unknown_timezone" : undefined,
      );
    }
    throw error;
  }
}

export function conversationTitle(conversation: {
  summary: string | null;
  opening: string | null;
  lastMessage: string | null;
}): string {
  const summary = conversation.summary?.trim();
  if (summary) return oneLine(summary, MAX_TITLE_GRAPHEMES);
  const untitled = untitledLine(conversation);
  if (untitled) return oneLine(untitled, MAX_TITLE_GRAPHEMES);
  return "New conversation";
}

export function listConversationChoices(
  candidates: ConversationCandidate[],
  here: string | null,
): string {
  const labels = candidates
    .slice(0, MAX_NAMED_CHANNELS)
    .map(
      (candidate) =>
        `"${conversationTitle(candidate)}" (${candidate.id === here ? "this conversation, " : ""}id: ${candidate.id})`,
    );
  if (candidates.length > MAX_NAMED_CHANNELS) labels.push("and others");
  return labels.join(", ");
}

export function titleFromGoal(title: string): string | null {
  try {
    return validTitle(oneLine(title, MAX_TITLE_CODE_POINTS));
  } catch {
    return null;
  }
}
