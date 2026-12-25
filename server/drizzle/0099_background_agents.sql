-- Safe non-destructive soft-tombstone for any pre-existing legacy remote bots (keeps transcripts readable via UnavailableBotAgent)
UPDATE "agent_profiles"
SET "deleted_at" = COALESCE("deleted_at", NOW())
WHERE "agent_id" IN (SELECT "id" FROM "agents" WHERE "type" <> 'built_in')
  AND "deleted_at" IS NULL;--> statement-breakpoint

ALTER TABLE "action_cards" DROP CONSTRAINT IF EXISTS "action_cards_source_kind_check";--> statement-breakpoint
ALTER TABLE "action_cards" ADD CONSTRAINT "action_cards_source_kind_check"
  CHECK ("action_cards"."source_kind" IN ('tool', 'routine', 'approval', 'failed_run', 'trigger', 'background_agent'));--> statement-breakpoint

-- 1. Registered Background Agents (local CLI/ACP, Desktop bridge, sandbox, and remote gateways)
CREATE TABLE "background_agents" (
  "id"                           TEXT PRIMARY KEY,
  "owner_user_id"                TEXT REFERENCES "users"("id") ON DELETE SET NULL,
  "visibility"                   "public"."agent_visibility" NOT NULL DEFAULT 'private',
  "default_bot_id"               TEXT REFERENCES "agents"("id") ON DELETE SET NULL,
  "manifest_id"                  TEXT,
  "name"                         TEXT NOT NULL,
  "slug"                         TEXT NOT NULL,
  "description"                  TEXT NOT NULL DEFAULT '',
  "driver"                       TEXT NOT NULL,
  "execution_locality"           TEXT NOT NULL,
  "auth_mode"                    TEXT NOT NULL DEFAULT 'api_key',
  "host_id"                      TEXT,
  "endpoint_url"                 TEXT,
  "command_config"               JSONB,
  "remote_config"                JSONB,
  "capabilities"                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  "limits_config"                JSONB NOT NULL DEFAULT '{}'::jsonb,
  "outbound_credential_id"       UUID REFERENCES "credentials"("id") ON DELETE SET NULL,
  "webhook_secret_credential_id" UUID REFERENCES "credentials"("id") ON DELETE SET NULL,
  "device_credential_id"         UUID REFERENCES "credentials"("id") ON DELETE SET NULL,
  "callback_token_hash"          TEXT,
  "callback_token_issued_at"     TIMESTAMPTZ,
  "allow_proactive_notify"       BOOLEAN NOT NULL DEFAULT TRUE,
  "status"                       TEXT NOT NULL DEFAULT 'offline',
  "last_heartbeat_at"            TIMESTAMPTZ,
  "last_probe_at"                TIMESTAMPTZ,
  "last_error"                   TEXT,
  "enabled"                      BOOLEAN NOT NULL DEFAULT TRUE,
  "deleted_at"                   TIMESTAMPTZ,
  "created_at"                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at"                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT "bg_agents_slug_check" CHECK (slug ~ '^[a-z0-9-]+$'),
  CONSTRAINT "bg_agents_driver_check" CHECK (
    driver IN (
      'acp_stdio', 'desktop_acp', 'acp_remote', 'a2a_http', 'http_async', 'cli_jsonl',
      'hermes_gateway', 'openclaw_gateway', 'codex_app_server', 'claude_native', 'pi_rpc'
    )
  ),
  CONSTRAINT "bg_agents_locality_check" CHECK (
    execution_locality IN ('local_host', 'desktop_bridge', 'sandbox', 'remote_http')
  ),
  CONSTRAINT "bg_agents_auth_mode_check" CHECK (
    auth_mode IN ('consumer_oauth', 'api_key', 'enterprise_cloud', 'service_token', 'none')
  ),
  CONSTRAINT "bg_agents_status_check" CHECK (
    status IN ('online', 'busy', 'needs_auth', 'pending_pairing', 'offline', 'paused', 'error')
  ),
  CONSTRAINT "bg_agents_remote_endpoint_check" CHECK (
    execution_locality <> 'remote_http' OR endpoint_url IS NOT NULL
  ),
  CONSTRAINT "bg_agents_consumer_oauth_private_check" CHECK (
    auth_mode <> 'consumer_oauth' OR (visibility = 'private' AND owner_user_id IS NOT NULL)
  )
);--> statement-breakpoint

CREATE INDEX "bg_agents_owner_deleted_idx" ON "background_agents" ("owner_user_id", "deleted_at");--> statement-breakpoint
CREATE INDEX "bg_agents_visibility_deleted_idx" ON "background_agents" ("visibility", "deleted_at");--> statement-breakpoint
CREATE INDEX "bg_agents_host_idx" ON "background_agents" ("host_id") WHERE "host_id" IS NOT NULL AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "bg_agents_owner_slug_uniq"
  ON "background_agents" ("owner_user_id", "slug") WHERE "owner_user_id" IS NOT NULL AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "bg_agents_org_slug_uniq"
  ON "background_agents" ("slug") WHERE "owner_user_id" IS NULL AND "deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "bg_agents_callback_token_hash_idx"
  ON "background_agents" ("callback_token_hash") WHERE "callback_token_hash" IS NOT NULL;--> statement-breakpoint

-- 2. Persistent stateful sessions (workspace/worktree binding, rolled-up spend, ground-truth diffs)
CREATE TABLE "background_agent_sessions" (
  "id"                    TEXT PRIMARY KEY,
  "background_agent_id"   TEXT NOT NULL REFERENCES "background_agents"("id") ON DELETE CASCADE,
  "owner_user_id"         TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "bot_id"                TEXT NOT NULL REFERENCES "agents"("id") ON DELETE CASCADE,
  "origin_channel_id"     TEXT,
  "origin_thread_id"      TEXT NOT NULL,
  "origin_run_id"         TEXT,
  "origin_initiator"      JSONB NOT NULL DEFAULT '{"kind":"person"}'::jsonb,
  "handoff_depth"         INTEGER NOT NULL DEFAULT 1,
  "parent_session_id"     TEXT REFERENCES "background_agent_sessions"("id") ON DELETE SET NULL,
  "external_session_id"   TEXT,
  "workspace_path"        TEXT,
  "worktree_path"         TEXT,
  "worktree_branch"       TEXT,
  "worktree_base_commit"  TEXT,
  "worktree_state"        TEXT NOT NULL DEFAULT 'none',
  "title"                 TEXT NOT NULL,
  "status"                TEXT NOT NULL DEFAULT 'active',
  "callback_mode"         TEXT NOT NULL DEFAULT 'wake_bot',
  "permission_mode"       TEXT NOT NULL DEFAULT 'worktree_auto',
  "pending_question_id"   TEXT,
  "pending_permission_id" TEXT,
  "wakeup_count"          INTEGER NOT NULL DEFAULT 0,
  "total_cost_usd_micros" BIGINT NOT NULL DEFAULT 0,
  "total_input_tokens"    BIGINT NOT NULL DEFAULT 0,
  "total_output_tokens"   BIGINT NOT NULL DEFAULT 0,
  "diff_summary"          JSONB,
  "action_card_id"        TEXT REFERENCES "action_cards"("id") ON DELETE SET NULL,
  "bot_goal_id"           TEXT REFERENCES "bot_goals"("id") ON DELETE SET NULL,
  "last_callback_at"      TIMESTAMPTZ,
  "metadata"              JSONB NOT NULL DEFAULT '{}'::jsonb,
  "closed_at"             TIMESTAMPTZ,
  "created_at"            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at"            TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT "bg_sessions_status_check" CHECK (
    status IN ('active', 'running', 'waiting_permission', 'waiting_bot', 'waiting_human', 'completed', 'failed', 'cancelled')
  ),
  CONSTRAINT "bg_sessions_callback_mode_check" CHECK (callback_mode IN ('wake_bot', 'notify_only', 'action_card_only')),
  CONSTRAINT "bg_sessions_permission_mode_check" CHECK (permission_mode IN ('worktree_auto', 'ask_always', 'read_only', 'full_auto_sandbox')),
  CONSTRAINT "bg_sessions_worktree_state_check" CHECK (worktree_state IN ('none', 'active', 'retained_for_review', 'cleaned')),
  CONSTRAINT "bg_sessions_depth_check" CHECK (handoff_depth >= 1),
  CONSTRAINT "bg_sessions_wakeup_count_check" CHECK (wakeup_count >= 0)
);--> statement-breakpoint

CREATE INDEX "bg_sessions_owner_status_updated_idx" ON "background_agent_sessions" ("owner_user_id", "status", "updated_at" DESC);--> statement-breakpoint
CREATE INDEX "bg_sessions_owner_bot_status_idx" ON "background_agent_sessions" ("owner_user_id", "bot_id", "status", "updated_at" DESC);--> statement-breakpoint
CREATE INDEX "bg_sessions_open_thread_idx" ON "background_agent_sessions" ("origin_thread_id", "status")
  WHERE "status" IN ('active', 'running', 'waiting_permission', 'waiting_bot', 'waiting_human');--> statement-breakpoint
CREATE INDEX "bg_sessions_open_goal_idx" ON "background_agent_sessions" ("bot_goal_id", "status")
  WHERE "bot_goal_id" IS NOT NULL AND "status" IN ('active', 'running', 'waiting_permission', 'waiting_bot', 'waiting_human');--> statement-breakpoint
CREATE INDEX "bg_sessions_external_idx" ON "background_agent_sessions" ("background_agent_id", "external_session_id")
  WHERE "external_session_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "bg_sessions_worktree_gc_idx" ON "background_agent_sessions" ("worktree_state", "updated_at")
  WHERE "worktree_state" IN ('active', 'retained_for_review');--> statement-breakpoint

-- 3. Individual dispatched execution units (idempotency, cursors, telemetry, revocable nonces, budgets)
CREATE TABLE "background_agent_runs" (
  "id"                      TEXT PRIMARY KEY,
  "session_id"              TEXT NOT NULL REFERENCES "background_agent_sessions"("id") ON DELETE CASCADE,
  "background_agent_id"     TEXT NOT NULL REFERENCES "background_agents"("id") ON DELETE CASCADE,
  "owner_user_id"           TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "bot_id"                  TEXT NOT NULL REFERENCES "agents"("id") ON DELETE CASCADE,
  "run_number"              INTEGER NOT NULL,
  "idempotency_key"         TEXT NOT NULL,
  "external_run_id"         TEXT,
  "watch_cursor"            TEXT,
  "status"                  TEXT NOT NULL DEFAULT 'queued',
  "input_envelope"          JSONB NOT NULL,
  "model_used"              TEXT,
  "input_tokens"            BIGINT NOT NULL DEFAULT 0,
  "output_tokens"           BIGINT NOT NULL DEFAULT 0,
  "cached_tokens"           BIGINT NOT NULL DEFAULT 0,
  "reasoning_tokens"        BIGINT NOT NULL DEFAULT 0,
  "cost_usd_micros"         BIGINT NOT NULL DEFAULT 0,
  "budget_limit_usd_micros" BIGINT,
  "result_summary"          TEXT,
  "result_payload"          JSONB,
  "error"                   TEXT,
  "callback_nonce_hash"     TEXT,
  "callback_expires_at"     TIMESTAMPTZ NOT NULL,
  "worker_owner"            TEXT,
  "lease_until"             TIMESTAMPTZ,
  "started_at"              TIMESTAMPTZ,
  "heartbeat_at"            TIMESTAMPTZ,
  "finished_at"             TIMESTAMPTZ,
  "timeout_at"              TIMESTAMPTZ NOT NULL,
  "created_at"              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at"              TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT "bg_runs_status_check" CHECK (
    status IN (
      'queued', 'dispatching', 'running', 'waiting_input', 'waiting_permission',
      'completed', 'failed', 'cancelled', 'timed_out', 'budget_exceeded'
    )
  ),
  CONSTRAINT "bg_runs_number_check" CHECK (run_number >= 1)
);--> statement-breakpoint

CREATE UNIQUE INDEX "bg_runs_session_number_uniq" ON "background_agent_runs" ("session_id", "run_number");--> statement-breakpoint
CREATE UNIQUE INDEX "bg_runs_owner_idempotency_uniq" ON "background_agent_runs" ("owner_user_id", "idempotency_key");--> statement-breakpoint
CREATE INDEX "bg_runs_active_timeout_idx" ON "background_agent_runs" ("status", "timeout_at")
  WHERE "status" IN ('queued', 'dispatching', 'running', 'waiting_input', 'waiting_permission');--> statement-breakpoint
CREATE INDEX "bg_runs_agent_active_idx" ON "background_agent_runs" ("background_agent_id", "status")
  WHERE "status" IN ('queued', 'dispatching', 'running', 'waiting_input', 'waiting_permission');--> statement-breakpoint
CREATE INDEX "bg_runs_owner_daily_spend_idx" ON "background_agent_runs" ("owner_user_id", "created_at" DESC)
  WHERE "cost_usd_micros" > 0;--> statement-breakpoint

-- 4. Append-only bidirectional timeline, replay dedup, inline-wait CAS & crash-safe coalescing
CREATE TABLE "background_agent_messages" (
  "id"                     TEXT PRIMARY KEY,
  "session_id"             TEXT NOT NULL REFERENCES "background_agent_sessions"("id") ON DELETE CASCADE,
  "run_id"                 TEXT REFERENCES "background_agent_runs"("id") ON DELETE SET NULL,
  "seq"                    BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
  "direction"              TEXT NOT NULL,
  "kind"                   TEXT NOT NULL,
  "external_event_id"      TEXT,
  "in_reply_to_id"         TEXT REFERENCES "background_agent_messages"("id") ON DELETE SET NULL,
  "inline_wait_expires_at" TIMESTAMPTZ,
  "content_text"           TEXT NOT NULL DEFAULT '',
  "payload"                JSONB NOT NULL DEFAULT '{}'::jsonb,
  "bot_consumed_at"        TIMESTAMPTZ,
  "bot_wakeup_work_key"    TEXT,
  "created_at"             TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT "bg_messages_direction_check" CHECK (direction IN ('bot_to_agent', 'agent_to_bot', 'human_to_agent', 'system')),
  CONSTRAINT "bg_messages_kind_check" CHECK (
    kind IN (
      'dispatch', 'steer', 'reply', 'progress', 'permission_request', 'permission_decision',
      'question', 'decision_needed', 'artifact', 'completed', 'failed', 'cancelled', 'usage_snapshot', 'proactive_notify'
    )
  )
);--> statement-breakpoint

CREATE INDEX "bg_messages_session_seq_idx" ON "background_agent_messages" ("session_id", "seq");--> statement-breakpoint
CREATE UNIQUE INDEX "bg_messages_dedup_uniq" ON "background_agent_messages" ("session_id", "external_event_id")
  WHERE "external_event_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "bg_messages_unconsumed_idx" ON "background_agent_messages" ("session_id", "seq")
  WHERE "direction" = 'agent_to_bot' AND "bot_consumed_at" IS NULL;--> statement-breakpoint

-- 5. Durable Postgres Desktop/Host Command Outbox (replaces in-memory host-access/broker.ts Maps)
CREATE TABLE "background_agent_host_commands" (
  "id"                  TEXT PRIMARY KEY,
  "host_id"             TEXT NOT NULL,
  "owner_user_id"       TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "background_agent_id" TEXT NOT NULL REFERENCES "background_agents"("id") ON DELETE CASCADE,
  "session_id"          TEXT REFERENCES "background_agent_sessions"("id") ON DELETE CASCADE,
  "run_id"              TEXT REFERENCES "background_agent_runs"("id") ON DELETE CASCADE,
  "command_kind"        TEXT NOT NULL,
  "priority"            INTEGER NOT NULL DEFAULT 10,
  "payload"             JSONB NOT NULL DEFAULT '{}'::jsonb,
  "status"              TEXT NOT NULL DEFAULT 'pending',
  "leased_until"        TIMESTAMPTZ,
  "result"              JSONB,
  "created_at"          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at"          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT "bg_host_cmd_kind_check" CHECK (
    command_kind IN ('detect', 'probe', 'start_run', 'steer', 'permission_reply', 'input_reply', 'cancel', 'worktree_diff', 'worktree_cleanup')
  ),
  CONSTRAINT "bg_host_cmd_status_check" CHECK (
    status IN ('pending', 'leased', 'acked', 'failed', 'expired')
  )
);--> statement-breakpoint

CREATE INDEX "bg_host_cmd_poll_idx" ON "background_agent_host_commands" ("host_id", "priority" ASC, "created_at" ASC)
  WHERE "status" IN ('pending', 'leased');
