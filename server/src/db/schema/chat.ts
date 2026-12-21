import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export type ChannelRunStatus =
  | "running"
  | "waiting_input"
  | "completed"
  | "stopped"
  | "failed";

export type ChannelMessageRole = "user" | "assistant" | "system";

export type ChannelMessageTextPart = {
  type: "text";
  text: string;
  state?: "streaming" | "done";
};

export type ChannelMessageReasoningPart = {
  type: "reasoning";
  text: string;
  state?: "streaming" | "done";
};

export type ChannelMessageFilePart = {
  type: "file";
  mediaType: string;
  url: string;
  filename?: string;
};

export type ChannelMessageToolPart = {
  type: `tool-${string}`;
  toolCallId: string;
  state:
    | "input-streaming"
    | "input-available"
    | "output-available"
    | "output-error"
    | "output-denied";
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

export type ChannelMessagePart =
  | ChannelMessageTextPart
  | ChannelMessageReasoningPart
  | ChannelMessageFilePart
  | ChannelMessageToolPart;

/**
 * Single-serialized JSONB column matching `server/src/db/schema/json.ts`.
 * Drizzle's built-in `jsonb()` double-serializes values under Bun's `SQL` driver.
 */
const jsonbParts = customType<{
  data: ChannelMessagePart[];
  driverData: unknown;
}>({
  dataType: () => "jsonb",
  toDriver: (value) => value,
});

export const channelRuns = pgTable(
  "channel_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: text("thread_id").notNull(),
    agentId: text("agent_id").notNull(),
    actorUserId: text("actor_user_id"),
    workerId: text("worker_id").notNull(),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    status: text("status").$type<ChannelRunStatus>().notNull(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("channel_runs_thread_started_idx").on(
      table.threadId,
      table.startedAt.desc(),
    ),
    uniqueIndex("channel_runs_active_thread_idx")
      .on(table.threadId)
      .where(sql`${table.status} = 'running'`),
    check(
      "channel_runs_status_check",
      sql`${table.status} IN ('running', 'waiting_input', 'completed', 'stopped', 'failed')`,
    ),
  ],
);

export const channelMessages = pgTable(
  "channel_messages",
  {
    id: text("id").primaryKey(),
    threadId: text("thread_id").notNull(),
    runId: uuid("run_id").references(() => channelRuns.id, {
      onDelete: "set null",
    }),
    seq: bigint("seq", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .notNull(),
    role: text("role").$type<ChannelMessageRole>().notNull(),
    parts: jsonbParts("parts").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("channel_messages_thread_seq_idx").on(table.threadId, table.seq),
    check(
      "channel_messages_role_check",
      sql`${table.role} IN ('user', 'assistant', 'system')`,
    ),
  ],
);
