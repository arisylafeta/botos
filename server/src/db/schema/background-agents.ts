import type {
  AuthMode,
  BackgroundAgentCommandConfig,
  BackgroundAgentDriverId,
  BackgroundAgentLimitsConfig,
  BackgroundAgentRemoteConfig,
  BackgroundAgentStatus,
  CallbackMode,
  DriverCapabilities,
  ExecutionLocality,
  HostCommandKind,
  HostCommandStatus,
  MessageDirection,
  MessageKind,
  PermissionMode,
  RunStatus,
  SessionStatus,
  WorktreeState,
} from "@openbot/shared/background-agents";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { actionCards } from "./action-cards";
import { botGoals } from "./bot-dock";
import { agents, credentials, users } from "./core";
import { agentVisibility } from "./coworker";
import { jsonb } from "./json";

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export type BackgroundAgentDiffFile = {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  additions: number;
  deletions: number;
};

export type BackgroundAgentDiffSummary = {
  filesChanged: number;
  insertions: number;
  deletions: number;
  commits: string[];
  dirty: boolean;
  files?: BackgroundAgentDiffFile[];
  patchPreview?: string;
  prUrl?: string;
};

/**
 * 1. Registered Background Agents (local CLI/ACP, Desktop bridge, sandbox, and remote gateways).
 * Zero new pgEnums: reuses `agent_visibility` and `credentials(kind='agent')` for Vault secrets.
 */
export const backgroundAgents = pgTable(
  "background_agents",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    visibility: agentVisibility("visibility").notNull().default("private"),
    defaultBotId: text("default_bot_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    manifestId: text("manifest_id"),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description").notNull().default(""),
    driver: text("driver").$type<BackgroundAgentDriverId>().notNull(),
    executionLocality: text("execution_locality")
      .$type<ExecutionLocality>()
      .notNull(),
    authMode: text("auth_mode").$type<AuthMode>().notNull().default("api_key"),
    hostId: text("host_id"),
    endpointUrl: text("endpoint_url"),
    commandConfig: jsonb(
      "command_config",
    ).$type<BackgroundAgentCommandConfig | null>(),
    remoteConfig: jsonb(
      "remote_config",
    ).$type<BackgroundAgentRemoteConfig | null>(),
    capabilities: jsonb("capabilities")
      .$type<Partial<DriverCapabilities>>()
      .notNull()
      .default({}),
    limitsConfig: jsonb("limits_config")
      .$type<Partial<BackgroundAgentLimitsConfig>>()
      .notNull()
      .default({}),
    outboundCredentialId: uuid("outbound_credential_id").references(
      () => credentials.id,
      { onDelete: "set null" },
    ),
    webhookSecretCredentialId: uuid("webhook_secret_credential_id").references(
      () => credentials.id,
      { onDelete: "set null" },
    ),
    deviceCredentialId: uuid("device_credential_id").references(
      () => credentials.id,
      { onDelete: "set null" },
    ),
    callbackTokenHash: text("callback_token_hash"),
    callbackTokenIssuedAt: timestamp("callback_token_issued_at", {
      withTimezone: true,
    }),
    allowProactiveNotify: boolean("allow_proactive_notify")
      .notNull()
      .default(true),
    status: text("status")
      .$type<BackgroundAgentStatus>()
      .notNull()
      .default("offline"),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    lastProbeAt: timestamp("last_probe_at", { withTimezone: true }),
    lastError: text("last_error"),
    enabled: boolean("enabled").notNull().default(true),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("bg_agents_owner_deleted_idx").on(table.ownerUserId, table.deletedAt),
    index("bg_agents_visibility_deleted_idx").on(
      table.visibility,
      table.deletedAt,
    ),
    index("bg_agents_host_idx")
      .on(table.hostId)
      .where(sql`${table.hostId} IS NOT NULL AND ${table.deletedAt} IS NULL`),
    uniqueIndex("bg_agents_owner_slug_uniq")
      .on(table.ownerUserId, table.slug)
      .where(
        sql`${table.ownerUserId} IS NOT NULL AND ${table.deletedAt} IS NULL`,
      ),
    uniqueIndex("bg_agents_org_slug_uniq")
      .on(table.slug)
      .where(sql`${table.ownerUserId} IS NULL AND ${table.deletedAt} IS NULL`),
    uniqueIndex("bg_agents_callback_token_hash_idx")
      .on(table.callbackTokenHash)
      .where(sql`${table.callbackTokenHash} IS NOT NULL`),
    check("bg_agents_slug_check", sql`${table.slug} ~ '^[a-z0-9-]+$'`),
    check(
      "bg_agents_driver_check",
      sql`${table.driver} IN ('acp_stdio', 'desktop_acp', 'acp_remote', 'a2a_http', 'http_async', 'cli_jsonl', 'hermes_gateway', 'openclaw_gateway', 'codex_app_server', 'claude_native', 'pi_rpc')`,
    ),
    check(
      "bg_agents_locality_check",
      sql`${table.executionLocality} IN ('local_host', 'desktop_bridge', 'sandbox', 'remote_http')`,
    ),
    check(
      "bg_agents_auth_mode_check",
      sql`${table.authMode} IN ('consumer_oauth', 'api_key', 'enterprise_cloud', 'service_token', 'none')`,
    ),
    check(
      "bg_agents_status_check",
      sql`${table.status} IN ('online', 'busy', 'needs_auth', 'pending_pairing', 'offline', 'paused', 'error')`,
    ),
    check(
      "bg_agents_remote_endpoint_check",
      sql`${table.executionLocality} <> 'remote_http' OR ${table.endpointUrl} IS NOT NULL`,
    ),
    check(
      "bg_agents_consumer_oauth_private_check",
      sql`${table.authMode} <> 'consumer_oauth' OR (${table.visibility} = 'private' AND ${table.ownerUserId} IS NOT NULL)`,
    ),
  ],
);

/**
 * 2. Persistent stateful sessions (workspace/worktree binding, rolled-up spend, ground-truth diffs).
 */
export const backgroundAgentSessions = pgTable(
  "background_agent_sessions",
  {
    id: text("id").primaryKey(),
    backgroundAgentId: text("background_agent_id")
      .notNull()
      .references(() => backgroundAgents.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    originChannelId: text("origin_channel_id"),
    originThreadId: text("origin_thread_id").notNull(),
    originRunId: text("origin_run_id"),
    originInitiator: jsonb("origin_initiator")
      .$type<AuditInitiator>()
      .notNull()
      .default({ kind: "person" }),
    handoffDepth: integer("handoff_depth").notNull().default(1),
    parentSessionId: text("parent_session_id").references(
      (): AnyPgColumn => backgroundAgentSessions.id,
      { onDelete: "set null" },
    ),
    externalSessionId: text("external_session_id"),
    workspacePath: text("workspace_path"),
    worktreePath: text("worktree_path"),
    worktreeBranch: text("worktree_branch"),
    worktreeBaseCommit: text("worktree_base_commit"),
    worktreeState: text("worktree_state")
      .$type<WorktreeState>()
      .notNull()
      .default("none"),
    title: text("title").notNull(),
    status: text("status").$type<SessionStatus>().notNull().default("active"),
    callbackMode: text("callback_mode")
      .$type<CallbackMode>()
      .notNull()
      .default("wake_bot"),
    permissionMode: text("permission_mode")
      .$type<PermissionMode>()
      .notNull()
      .default("worktree_auto"),
    pendingQuestionId: text("pending_question_id"),
    pendingPermissionId: text("pending_permission_id"),
    wakeupCount: integer("wakeup_count").notNull().default(0),
    totalCostUsdMicros: bigint("total_cost_usd_micros", { mode: "number" })
      .notNull()
      .default(0),
    totalInputTokens: bigint("total_input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    totalOutputTokens: bigint("total_output_tokens", { mode: "number" })
      .notNull()
      .default(0),
    diffSummary: jsonb(
      "diff_summary",
    ).$type<BackgroundAgentDiffSummary | null>(),
    actionCardId: text("action_card_id").references(() => actionCards.id, {
      onDelete: "set null",
    }),
    botGoalId: text("bot_goal_id").references(() => botGoals.id, {
      onDelete: "set null",
    }),
    lastCallbackAt: timestamp("last_callback_at", { withTimezone: true }),
    metadata: jsonb("metadata").notNull().default({}),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("bg_sessions_owner_status_updated_idx").on(
      table.ownerUserId,
      table.status,
      table.updatedAt.desc(),
    ),
    index("bg_sessions_owner_bot_status_idx").on(
      table.ownerUserId,
      table.botId,
      table.status,
      table.updatedAt.desc(),
    ),
    index("bg_sessions_open_thread_idx")
      .on(table.originThreadId, table.status)
      .where(
        sql`${table.status} IN ('active', 'running', 'waiting_permission', 'waiting_bot', 'waiting_human')`,
      ),
    index("bg_sessions_open_goal_idx")
      .on(table.botGoalId, table.status)
      .where(
        sql`${table.botGoalId} IS NOT NULL AND ${table.status} IN ('active', 'running', 'waiting_permission', 'waiting_bot', 'waiting_human')`,
      ),
    index("bg_sessions_external_idx")
      .on(table.backgroundAgentId, table.externalSessionId)
      .where(sql`${table.externalSessionId} IS NOT NULL`),
    index("bg_sessions_worktree_gc_idx")
      .on(table.worktreeState, table.updatedAt)
      .where(sql`${table.worktreeState} IN ('active', 'retained_for_review')`),
    check(
      "bg_sessions_status_check",
      sql`${table.status} IN ('active', 'running', 'waiting_permission', 'waiting_bot', 'waiting_human', 'completed', 'failed', 'cancelled')`,
    ),
    check(
      "bg_sessions_callback_mode_check",
      sql`${table.callbackMode} IN ('wake_bot', 'notify_only', 'action_card_only')`,
    ),
    check(
      "bg_sessions_permission_mode_check",
      sql`${table.permissionMode} IN ('worktree_auto', 'ask_always', 'read_only', 'full_auto_sandbox')`,
    ),
    check(
      "bg_sessions_worktree_state_check",
      sql`${table.worktreeState} IN ('none', 'active', 'retained_for_review', 'cleaned')`,
    ),
    check("bg_sessions_depth_check", sql`${table.handoffDepth} >= 1`),
    check("bg_sessions_wakeup_count_check", sql`${table.wakeupCount} >= 0`),
  ],
);

/**
 * 3. Individual dispatched execution units (idempotency, cursors, telemetry, revocable nonces, budgets).
 */
export const backgroundAgentRuns = pgTable(
  "background_agent_runs",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => backgroundAgentSessions.id, { onDelete: "cascade" }),
    backgroundAgentId: text("background_agent_id")
      .notNull()
      .references(() => backgroundAgents.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    botId: text("bot_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    runNumber: integer("run_number").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    externalRunId: text("external_run_id"),
    watchCursor: text("watch_cursor"),
    status: text("status").$type<RunStatus>().notNull().default("queued"),
    inputEnvelope: jsonb("input_envelope").notNull(),
    modelUsed: text("model_used"),
    inputTokens: bigint("input_tokens", { mode: "number" })
      .notNull()
      .default(0),
    outputTokens: bigint("output_tokens", { mode: "number" })
      .notNull()
      .default(0),
    cachedTokens: bigint("cached_tokens", { mode: "number" })
      .notNull()
      .default(0),
    reasoningTokens: bigint("reasoning_tokens", { mode: "number" })
      .notNull()
      .default(0),
    costUsdMicros: bigint("cost_usd_micros", { mode: "number" })
      .notNull()
      .default(0),
    budgetLimitUsdMicros: bigint("budget_limit_usd_micros", {
      mode: "number",
    }),
    resultSummary: text("result_summary"),
    resultPayload: jsonb("result_payload"),
    error: text("error"),
    callbackNonceHash: text("callback_nonce_hash"),
    callbackExpiresAt: timestamp("callback_expires_at", {
      withTimezone: true,
    }).notNull(),
    workerOwner: text("worker_owner"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    timeoutAt: timestamp("timeout_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("bg_runs_session_number_uniq").on(
      table.sessionId,
      table.runNumber,
    ),
    uniqueIndex("bg_runs_owner_idempotency_uniq").on(
      table.ownerUserId,
      table.idempotencyKey,
    ),
    index("bg_runs_active_timeout_idx")
      .on(table.status, table.timeoutAt)
      .where(
        sql`${table.status} IN ('queued', 'dispatching', 'running', 'waiting_input', 'waiting_permission')`,
      ),
    index("bg_runs_agent_active_idx")
      .on(table.backgroundAgentId, table.status)
      .where(
        sql`${table.status} IN ('queued', 'dispatching', 'running', 'waiting_input', 'waiting_permission')`,
      ),
    index("bg_runs_owner_daily_spend_idx")
      .on(table.ownerUserId, table.createdAt.desc())
      .where(sql`${table.costUsdMicros} > 0`),
    check(
      "bg_runs_status_check",
      sql`${table.status} IN ('queued', 'dispatching', 'running', 'waiting_input', 'waiting_permission', 'completed', 'failed', 'cancelled', 'timed_out', 'budget_exceeded')`,
    ),
    check("bg_runs_number_check", sql`${table.runNumber} >= 1`),
  ],
);

/**
 * 4. Append-only bidirectional timeline, replay dedup, inline-wait CAS & crash-safe coalescing.
 */
export const backgroundAgentMessages = pgTable(
  "background_agent_messages",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => backgroundAgentSessions.id, { onDelete: "cascade" }),
    runId: text("run_id").references(() => backgroundAgentRuns.id, {
      onDelete: "set null",
    }),
    seq: bigint("seq", { mode: "number" })
      .generatedAlwaysAsIdentity()
      .notNull(),
    direction: text("direction").$type<MessageDirection>().notNull(),
    kind: text("kind").$type<MessageKind>().notNull(),
    externalEventId: text("external_event_id"),
    inReplyToId: text("in_reply_to_id").references(
      (): AnyPgColumn => backgroundAgentMessages.id,
      { onDelete: "set null" },
    ),
    inlineWaitExpiresAt: timestamp("inline_wait_expires_at", {
      withTimezone: true,
    }),
    contentText: text("content_text").notNull().default(""),
    payload: jsonb("payload").notNull().default({}),
    botConsumedAt: timestamp("bot_consumed_at", { withTimezone: true }),
    botWakeupWorkKey: text("bot_wakeup_work_key"),
    createdAt: createdAt(),
  },
  (table) => [
    index("bg_messages_session_seq_idx").on(table.sessionId, table.seq),
    uniqueIndex("bg_messages_dedup_uniq")
      .on(table.sessionId, table.externalEventId)
      .where(sql`${table.externalEventId} IS NOT NULL`),
    index("bg_messages_unconsumed_idx")
      .on(table.sessionId, table.seq)
      .where(
        sql`${table.direction} = 'agent_to_bot' AND ${table.botConsumedAt} IS NULL`,
      ),
    check(
      "bg_messages_direction_check",
      sql`${table.direction} IN ('bot_to_agent', 'agent_to_bot', 'human_to_agent', 'system')`,
    ),
    check(
      "bg_messages_kind_check",
      sql`${table.kind} IN ('dispatch', 'steer', 'reply', 'progress', 'permission_request', 'permission_decision', 'question', 'decision_needed', 'artifact', 'completed', 'failed', 'cancelled', 'usage_snapshot', 'proactive_notify')`,
    ),
  ],
);

/**
 * 5. Durable Postgres Desktop/Host Command Outbox (replaces in-memory host-access/broker.ts Maps).
 */
export const backgroundAgentHostCommands = pgTable(
  "background_agent_host_commands",
  {
    id: text("id").primaryKey(),
    hostId: text("host_id").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    backgroundAgentId: text("background_agent_id")
      .notNull()
      .references(() => backgroundAgents.id, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => backgroundAgentSessions.id, {
      onDelete: "cascade",
    }),
    runId: text("run_id").references(() => backgroundAgentRuns.id, {
      onDelete: "cascade",
    }),
    commandKind: text("command_kind").$type<HostCommandKind>().notNull(),
    priority: integer("priority").notNull().default(10),
    payload: jsonb("payload").notNull().default({}),
    status: text("status")
      .$type<HostCommandStatus>()
      .notNull()
      .default("pending"),
    leasedUntil: timestamp("leased_until", { withTimezone: true }),
    result: jsonb("result"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("bg_host_cmd_poll_idx")
      .on(table.hostId, table.priority, table.createdAt)
      .where(sql`${table.status} IN ('pending', 'leased')`),
    check(
      "bg_host_cmd_kind_check",
      sql`${table.commandKind} IN ('detect', 'probe', 'start_run', 'steer', 'permission_reply', 'input_reply', 'cancel', 'worktree_diff', 'worktree_cleanup')`,
    ),
    check(
      "bg_host_cmd_status_check",
      sql`${table.status} IN ('pending', 'leased', 'acked', 'failed', 'expired')`,
    ),
  ],
);

export type BackgroundAgentRow = typeof backgroundAgents.$inferSelect;
export type NewBackgroundAgentRow = typeof backgroundAgents.$inferInsert;
export type BackgroundAgentSessionRow =
  typeof backgroundAgentSessions.$inferSelect;
export type BackgroundAgentRunRow = typeof backgroundAgentRuns.$inferSelect;
export type BackgroundAgentMessageRow =
  typeof backgroundAgentMessages.$inferSelect;
export type BackgroundAgentHostCommandRow =
  typeof backgroundAgentHostCommands.$inferSelect;
