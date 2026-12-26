/**
 * Derives live task state by reading the work queue, approval inbox, and question waits rather
 * than maintaining a duplicate status ledger. Only the person's `resolved_at` lives on `bot_tasks`.
 */
import { and, desc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { DECISION_KIND } from "../../approvals/decision-waits";
import type { Database } from "../../db/client";
import {
  approvalRequests,
  botTasks,
  channels,
  intelligenceChannelMappings,
  workItems,
} from "../../db/schema";
import { DEFAULT_MAX_ATTEMPTS } from "../../work/queue";
import {
  FAILED_LINE,
  NEVER_STARTED,
  nextStepOf,
  PROACTIVE_TASK_KIND,
  plainFailure,
  TASK_RUNS,
  waitingLine,
} from "./state-lines";

export {
  ASK_LINE,
  FAILED_LINE,
  nextStepOf,
  PROACTIVE_TASK_KIND,
  plainFailure,
  replyEnding,
  replyTail,
  TASK_RUNS,
  taskStatus,
  waitingLine,
} from "./state-lines";

const STARTING_MS = 60_000;

export type TaskRow = typeof botTasks.$inferSelect;

export type TaskState = {
  resolvedAt: Date | null;
  turnInput: Record<string, unknown> | null;
  turns: number;
  needsInput: boolean;
  working: boolean;
  threadId: string | null;
  failure: string | null;
  failedAt: Date | null;
  next: string | null;
};

const payload = (field: string) => sql<string>`${workItems.payload}->>${field}`;
const approvalThread = sql<string>`${approvalRequests.action}->>'threadId'`;
const answeredThread = sql<string>`${workItems.payload}->'question'->>'threadId'`;

/** Reads live state for a list of tasks in a bounded set of owner-scoped queries. */
export async function readTaskStates(
  database: Database,
  owner: string,
  rows: readonly TaskRow[],
  now: Date,
): Promise<Map<string, TaskState>> {
  const state = new Map<string, TaskState>(
    rows.map((row) => [
      row.id,
      {
        resolvedAt: row.resolvedAt,
        turnInput: null,
        turns: 0,
        needsInput: false,
        working: false,
        threadId: null,
        failure: null,
        failedAt: null,
        next: null,
      },
    ]),
  );
  if (rows.length === 0) return state;
  const channelIds = rows.map((row) => row.channelId);
  const taskOfChannel = new Map(rows.map((row) => [row.channelId, row.id]));
  const entryOfChannel = (channelId: string | null | undefined) =>
    state.get(taskOfChannel.get(channelId ?? "") ?? "");

  const [lastSaid, threads] = await Promise.all([
    database
      .select({
        id: channels.id,
        lastMessage: channels.lastMessage,
        lastMessageAt: channels.lastMessageAt,
        byBot: sql<boolean>`${channels.lastMessageAgentId} is not null`,
        sourceId: channels.lastMessageSourceId,
      })
      .from(channels)
      .where(inArray(channels.id, channelIds)),
    database
      .select({
        channelId: intelligenceChannelMappings.channelId,
        threadId: intelligenceChannelMappings.threadId,
      })
      .from(intelligenceChannelMappings)
      .where(
        and(
          eq(intelligenceChannelMappings.userId, owner),
          inArray(intelligenceChannelMappings.channelId, channelIds),
        ),
      ),
  ]);
  const channelOfThread = new Map(
    threads.map((row) => [row.threadId, row.channelId]),
  );
  for (const row of threads) {
    const entry = entryOfChannel(row.channelId);
    if (entry) entry.threadId = row.threadId;
  }
  const threadIds = [...channelOfThread.keys()];
  const inThreads = (expression: SQL) =>
    threadIds.length > 0 ? inArray(expression, threadIds) : sql`false`;
  const mark = (
    channelId: string | null | undefined,
    field: "needsInput" | "working",
  ) => {
    const entry = entryOfChannel(channelId);
    if (entry) entry[field] = true;
  };
  const waitingFor = new Map<TaskState, { at: Date; line: string }>();
  const waitsFor = (
    channelId: string | null | undefined,
    at: Date,
    line: string,
  ) => {
    const entry = entryOfChannel(channelId);
    if (!entry) return;
    if (entry.resolvedAt && at <= entry.resolvedAt) return;
    entry.needsInput = true;
    const known = waitingFor.get(entry);
    if (!known || at > known.at) waitingFor.set(entry, { at, line });
  };

  const taskIds = rows.map((row) => row.id);
  const [approvals, questions, decisions, turns, carriedOn] = await Promise.all(
    [
      database
        .select({
          threadId: approvalThread,
          toolRef: sql<string>`${approvalRequests.action}->>'toolRef'`,
          scope: sql<string>`${approvalRequests.action}->>'scope'`,
          target: sql<unknown>`${approvalRequests.action}->'target'`,
          handOff: sql<boolean>`coalesce(${approvalRequests.action}->'policy'->>'behaviour' = 'hand_off', false)`,
          createdAt: approvalRequests.createdAt,
        })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, owner),
            eq(approvalRequests.status, "pending"),
            inThreads(approvalThread),
          ),
        ),
      database
        .select({
          channelId: payload("channelId"),
          threadId: payload("threadId"),
          question: payload("question"),
          createdAt: workItems.createdAt,
        })
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, "person.question"),
            isNull(workItems.finishedAt),
            sql`${payload("actorId")} = ${owner}`,
            or(
              inArray(payload("channelId"), channelIds),
              inThreads(payload("threadId")),
            ),
          ),
        ),
      database
        .select({
          channelId: payload("channelId"),
          title: payload("title"),
          createdAt: workItems.createdAt,
        })
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, DECISION_KIND),
            isNull(workItems.finishedAt),
            sql`${payload("actorId")} = ${owner}`,
            inArray(payload("channelId"), channelIds),
          ),
        ),
      database
        .select({
          key: workItems.key,
          taskId: payload("taskId"),
          input: workItems.payload,
          acceptedAt: sql`extract(epoch from ${workItems.createdAt})`.mapWith(
            Number,
          ),
          afterResolution: sql<boolean>`coalesce(${workItems.createdAt} > ${botTasks.resolvedAt}, false)`,
          outcomeAt: sql`extract(epoch from coalesce(
          ${workItems.finishedAt},
          case when ${workItems.claimedBy} is not null then ${workItems.leaseUntil} end,
          ${workItems.updatedAt}
        ))`.mapWith(Number),
          attempts: workItems.attempts,
          live: sql<boolean>`coalesce(${workItems.leaseUntil} > now(), false)`,
          finished: sql<boolean>`${workItems.finishedAt} is not null`,
          lastError: workItems.lastError,
          claimed: sql<boolean>`${workItems.claimedBy} is not null`,
          updatedAt: workItems.updatedAt,
          leaseUntil: workItems.leaseUntil,
        })
        .from(workItems)
        .innerJoin(botTasks, eq(botTasks.id, payload("taskId")))
        .where(
          and(
            eq(workItems.kind, PROACTIVE_TASK_KIND),
            inArray(payload("taskId"), taskIds),
          ),
        )
        .orderBy(desc(workItems.createdAt), desc(workItems.key)),
      Promise.all([
        database
          .select({ threadId: approvalThread })
          .from(workItems)
          .innerJoin(
            approvalRequests,
            eq(approvalRequests.id, payload("approvalId")),
          )
          .where(
            and(
              eq(workItems.kind, "approval.resume"),
              isNull(workItems.finishedAt),
              eq(approvalRequests.ownerUserId, owner),
              inThreads(approvalThread),
              sql`(${workItems.attempts} < ${DEFAULT_MAX_ATTEMPTS} or ${workItems.leaseUntil} > now())`,
            ),
          ),
        database
          .select({ threadId: answeredThread })
          .from(workItems)
          .where(
            and(
              eq(workItems.kind, "person.response"),
              isNull(workItems.finishedAt),
              sql`${payload("ownerUserId")} = ${owner}`,
              inThreads(answeredThread),
              sql`(${workItems.attempts} < ${DEFAULT_MAX_ATTEMPTS} or ${workItems.leaseUntil} > now())`,
            ),
          ),
      ]).then(([resuming, answering]) => [...resuming, ...answering]),
    ],
  );
  for (const row of approvals)
    waitsFor(
      channelOfThread.get(row.threadId),
      row.createdAt,
      waitingLine({
        kind: "approval",
        toolRef: row.toolRef ?? "",
        scope: row.scope ?? "",
        target: row.target,
        handOff: row.handOff,
      }),
    );
  for (const decision of decisions)
    waitsFor(
      decision.channelId,
      decision.createdAt,
      decision.title
        ? waitingLine({ kind: "question", question: decision.title })
        : "Waiting for your answer",
    );
  for (const question of questions)
    waitsFor(
      question.channelId ?? channelOfThread.get(question.threadId ?? ""),
      question.createdAt,
      waitingLine({ kind: "question", question: question.question ?? "" }),
    );

  const latestOutcome = new Map<string, (typeof turns)[number]>();
  const unfinished = new Map<string, (typeof turns)[number]>();
  for (const turn of turns) {
    const entry = state.get(turn.taskId);
    if (!entry) continue;
    entry.turns += 1;
    if (turn.afterResolution) entry.resolvedAt = null;
    const latest = latestOutcome.get(turn.taskId);
    if (!latest || turn.outcomeAt > latest.outcomeAt)
      latestOutcome.set(turn.taskId, turn);
    if (
      !turn.finished &&
      (turn.live || turn.attempts < TASK_RUNS) &&
      !unfinished.has(turn.taskId)
    )
      unfinished.set(turn.taskId, turn);
  }

  const saidIn = new Map(lastSaid.map((said) => [said.id, said]));
  for (const row of rows) {
    const entry = state.get(row.id);
    if (!entry) continue;
    const said = saidIn.get(row.channelId);
    if (said) entry.next = nextStepOf(said.lastMessage, said.byBot);
    if (
      entry.resolvedAt &&
      said?.lastMessageAt &&
      said.sourceId === null &&
      said.lastMessageAt > entry.resolvedAt
    )
      entry.resolvedAt = null;

    const turn = unfinished.get(row.id) ?? latestOutcome.get(row.id);
    entry.turnInput = turn?.input ?? null;
    if (!turn) {
      if (now.getTime() - row.createdAt.getTime() < STARTING_MS)
        entry.working = true;
      else {
        entry.failure = plainFailure(NEVER_STARTED);
        entry.failedAt = new Date(row.createdAt.getTime() + STARTING_MS);
      }
      continue;
    }
    if (turn.finished) continue;
    if (turn.live || turn.attempts < TASK_RUNS) {
      entry.working = true;
      continue;
    }
    const cutOff = turn.claimed && turn.leaseUntil !== null;
    const failedAt =
      cutOff && turn.leaseUntil ? turn.leaseUntil : turn.updatedAt;
    const saidSince =
      said?.lastMessageAt != null &&
      said.lastMessageAt > failedAt &&
      !(said.sourceId?.endsWith(FAILED_LINE) ?? false);
    if (saidSince) continue;
    entry.failure = plainFailure(cutOff ? null : turn.lastError);
    entry.failedAt = failedAt;
  }
  for (const row of carriedOn)
    mark(channelOfThread.get(row.threadId), "working");
  for (const [entry, waiting] of waitingFor) entry.next = waiting.line;
  return state;
}
