import type {
  GoalContract,
  GoalGate,
  GoalStatus,
  GoalVerdict,
  GoalWaitBarrier,
  TodoItem,
} from "@openbot/shared/bot-dock";
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { agents, users } from "./core";
import { jsonb } from "./json";

export const botTodos = pgTable(
  "bot_todos",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull().default("default"),
    todos: jsonb("todos").$type<TodoItem[]>().notNull().default([]),
    revision: integer("revision").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "bot_todos_pkey",
      columns: [table.userId, table.botId],
    }),
    index("bot_todos_user_bot_idx").on(table.userId, table.botId),
  ],
);

export type BotTodosRow = typeof botTodos.$inferSelect;

export const botGoals = pgTable(
  "bot_goals",
  {
    id: text("id").primaryKey(),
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
    lastVerdict: text("last_verdict").$type<GoalVerdict | null>(),
    lastReason: text("last_reason").notNull().default(""),
    pausedReason: text("paused_reason"),
    contract: jsonb("contract").$type<GoalContract>().notNull().default({
      outcome: "",
      verification: "",
      constraints: "",
      boundaries: "",
      stop_when: "",
    }),
    subgoals: jsonb("subgoals").$type<string[]>().notNull().default([]),
    gate: jsonb("gate").$type<GoalGate | null>(),
    waitBarrier: jsonb("wait_barrier").$type<GoalWaitBarrier | null>(),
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
      table.updatedAt,
    ),
    uniqueIndex("bot_goals_one_open_per_user_bot_idx")
      .on(table.userId, table.botId)
      .where(sql`${table.status} <> 'cleared'`),
    check(
      "bot_goals_status_check",
      sql`${table.status} IN ('active', 'paused', 'done', 'cleared')`,
    ),
    check(
      "bot_goals_last_verdict_check",
      sql`${table.lastVerdict} IS NULL OR ${table.lastVerdict} IN ('continue', 'done', 'blocked', 'wait')`,
    ),
    check(
      "bot_goals_turns_check",
      sql`${table.turnsUsed} >= 0 AND ${table.maxTurns} >= 1 AND ${table.maxTurns} <= 100`,
    ),
  ],
);

export type BotGoalRow = typeof botGoals.$inferSelect;
