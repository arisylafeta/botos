import type {
  ActionCardDataRow,
  ActionCardIcon,
  ActionCardKind,
  ActionCardPreview,
  ActionCardResolution,
  ActionCardSourceKind,
  ActionCardStage,
  ActionCardStatus,
  ActionCardStopReason,
  ActionCardVerification,
} from "@openbot/shared/action-card";
import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { agents, users } from "./core";

/** Typed single-serialized JSONB helper matching `./json.ts` so Bun's SQL driver never double-serializes. */
function typedJsonb<T>(name: string) {
  return customType<{ data: T; driverData: unknown }>({
    dataType: () => "jsonb",
    toDriver: (value) => value,
  })(name);
}

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const actionCards = pgTable(
  "action_cards",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    channelId: text("channel_id"),
    sourceKind: text("source_kind").$type<ActionCardSourceKind>().notNull(),
    sourceRef: text("source_ref"),
    ref: text("ref").notNull(),
    topic: text("topic"),
    stage: typedJsonb<ActionCardStage>("stage"),
    status: text("status").$type<ActionCardStatus>().notNull(),
    stopReason: text("stop_reason").$type<ActionCardStopReason>().notNull(),
    kind: text("kind").$type<ActionCardKind>().notNull(),
    icons: typedJsonb<ActionCardIcon[]>("icons"),
    headline: text("headline").notNull(),
    summary: text("summary").notNull(),
    recommendation: text("recommendation"),
    verification: typedJsonb<ActionCardVerification>("verification"),
    rows: typedJsonb<ActionCardDataRow[]>("rows").notNull().default([]),
    preview: typedJsonb<ActionCardPreview>("preview"),
    ctaLabel: text("cta_label").notNull(),
    safetyFloor: text("safety_floor"),
    recipientLabel: text("recipient_label"),
    resolution: typedJsonb<ActionCardResolution>("resolution"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("action_cards_owner_status_updated_idx").on(
      table.ownerUserId,
      table.status,
      table.updatedAt.desc(),
    ),
    uniqueIndex("action_cards_owner_source_unique_idx")
      .on(table.ownerUserId, table.sourceKind, table.sourceRef)
      .where(sql`${table.sourceRef} IS NOT NULL`),
    check(
      "action_cards_source_kind_check",
      sql`${table.sourceKind} IN ('tool', 'routine', 'approval', 'failed_run', 'trigger', 'background_agent')`,
    ),
    check(
      "action_cards_status_check",
      sql`${table.status} IN ('working', 'needs_you', 'ready', 'failed', 'done')`,
    ),
    check(
      "action_cards_stop_reason_check",
      sql`${table.stopReason} IN ('decision', 'review', 'blocked', 'stalled', 'failed', 'done')`,
    ),
    check(
      "action_cards_kind_check",
      sql`${table.kind} IN ('draft', 'steps', 'choice', 'artifact', 'error', 'approval', 'decision', 'questions', 'briefing', 'merge', 'media', 'browser_control')`,
    ),
  ],
);

export type ActionCardRow = typeof actionCards.$inferSelect;
export type NewActionCardRow = typeof actionCards.$inferInsert;
