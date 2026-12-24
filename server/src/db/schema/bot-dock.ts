import type {
  GoalContract,
  GoalStatus,
  GoalVerdict,
  GoalWaitBarrier,
  TodoItem,
} from "@openbot/shared/bot-dock";
import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, users } from "./core";

/** Single-serialized JSONB helper matching `./json.ts` so Bun's SQL driver never double-serializes. */
function typedJsonb<T>(name: string) {
  return customType<{ data: T; driverData: unknown }>({
    dataType: () => "jsonb",
    toDriver: (value) => value,
  })(name);
}

export const botTodos = pgTable(
  "bot_todos",
  {
    botId: text("bot_id")
      .primaryKey()
      .references(() => agents.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().default("default"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull().default(0),
    items: typedJsonb<TodoItem[]>("items").notNull().default([]),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("bot_todos_user_updated_idx").on(
      table.userId,
      table.updatedAt.desc(),
    ),
  ],
);

export const botGoals = pgTable(
  "bot_goals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    botId: text("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().default("default"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    status: text("status").$type<GoalStatus>().notNull().default("active"),
    turnsUsed: integer("turns_used").notNull().default(0),
    maxTurns: integer("max_turns").notNull().default(15),
    contract: typedJsonb<GoalContract>("contract").notNull().default({
      outcome: "",
      verification: "",
      constraints: "",
      boundaries: "",
      stop_when: "",
    }),
    subgoals: typedJsonb<string[]>("subgoals").notNull().default([]),
    pausedReason: text("paused_reason"),
    lastVerdict: text("last_verdict").$type<GoalVerdict>(),
    lastReason: text("last_reason"),
    waitBarrier: typedJsonb<GoalWaitBarrier | null>("wait_barrier"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("bot_goals_user_bot_updated_idx").on(
      table.userId,
      table.botId,
      table.updatedAt.desc(),
    ),
    check(
      "bot_goals_status_check",
      sql`${table.status} IN ('active', 'paused', 'done', 'cleared')`,
    ),
    check(
      "bot_goals_last_verdict_check",
      sql`${table.lastVerdict} IS NULL OR ${table.lastVerdict} IN ('continue', 'done', 'blocked', 'wait')`,
    ),
  ],
);

export type BotTodosRow = typeof botTodos.$inferSelect;
export type BotGoalRow = typeof botGoals.$inferSelect;
