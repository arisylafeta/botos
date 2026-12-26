/**
 * Leaf persisted column types for `server/src/db/schema/*.ts`.
 *
 * Pure type definitions with ZERO upward imports into server domain modules so `db/schema/`
 * remains an acyclic leaf in the module graph. Structurally identical to their domain
 * counterparts (verified at compile time by `server/tests/db/schema-leaf.test.ts`).
 */
import type { ApprovalContinuation } from "@openbot/toolkit/continuation";
import type { HeadlessWaiting } from "@openbot/toolkit/headless-tools";
import type { AuditInitiator } from "@openbot/toolkit/initiator";

/* ------------------------------------------------------------------------------------------------
 * Approvals persisted column types
 * ---------------------------------------------------------------------------------------------- */

export type ApprovalDecision =
  | "allow_once"
  | "allow_conversation"
  | "allow_always"
  | "deny"
  | "handled";

export type ActionKind =
  | "deleting"
  | "sending"
  | "sharing"
  | "publishing"
  | "payments"
  | "credentials"
  | "security_settings";

export type ActionKindPolicy = "open" | "ask" | "hand_off";

export type RuleBehaviour = "allow" | "pre_approved" | "ask" | "hand_off";

export type HostCommandPolicy = "ask" | "allow" | "never";

export type PersistedAuditEventType =
  | "configuration.changed"
  | "credential.created"
  | "credential.rotated"
  | "credential.rotation_refused"
  | "credential.revoked"
  | "channel.routed"
  | "delivery.received"
  | "delivery.sent"
  | "delivery.opted_out"
  | "delivery.failed"
  | "channel.deleted"
  | "agent.dial_refused"
  | "agent.stream_stalled"
  | "agent.tool_limit_refused"
  | "mcp.tools_discovered"
  | "mcp.call_succeeded"
  | "mcp.call_rejected"
  | "mcp.call_failed"
  | "mcp.callback_refused"
  | "mcp.oauth_client_registered"
  | "mcp.oauth_client_read_failed"
  | "mcp.connection_verified"
  | "mcp.account_connected"
  | "mcp.authorization_unreconciled"
  | "mcp.account_disconnected"
  | "mcp.authorization_cancelled"
  | "mcp.cancelled_grant_left_live"
  | "mcp.account_mode_changed"
  | "shared_use.requested"
  | "shared_use.approved"
  | "shared_use.declined"
  | "shared_use.owner_approved"
  | "shared_use.owner_withdrawn"
  | "app_access.requested"
  | "app_access.cancelled"
  | "app_access.approved"
  | "app_access.dismissed"
  | "app_access.refused"
  | "app_access.owner_granted"
  | "app_access.owner_revoked"
  | "plugin.grants_translated"
  | "plugin.grants_changed"
  | "computer.action_allowed"
  | "computer.action_refused"
  | "computer.action_failed"
  | "computer.action_stopped"
  | "computer.help_requested"
  | "computer.help_cancelled"
  | "computer.control_taken"
  | "computer.control_released"
  | "computer.secret_requested"
  | "computer.secret_supplied"
  | "computer.sign_in_requested"
  | "computer.sign_in_code_requested"
  | "computer.sign_in_completed"
  | "computer.sign_in_failed"
  | "computer.sign_in_cancelled"
  | "password.saved"
  | "password.deleted"
  | "computer.stopped"
  | "computer.reset"
  | "computer.browser_cleared"
  | "computer.updated"
  | "computer.policy_loaded"
  | "computer.policy_changed"
  | "computer.policy_translated"
  | "computer.isolation_loaded"
  | "bot.declined"
  | "component.granted"
  | "component.revoked"
  | "component.published"
  | "component.unpublished"
  | "component.draft_saved"
  | "component.description_updated"
  | "component.refused"
  | "component.function_granted"
  | "component.function_revoked"
  | "component.function_called"
  | "component.function_refused"
  | "component.function_failed"
  | "person.role_changed"
  | "person.access_revoked"
  | "person.access_restored"
  | "audit.exported"
  | "audit.asked"
  | "what_if.asked"
  | "what_if.checked"
  | "session.signed_in"
  | "session.refused"
  | "person.admin_by_configuration"
  | "identity_provider.registered"
  | "identity_provider.removed"
  | "bot.created"
  | "bot.updated"
  | "bot.duplicated"
  | "bot.hidden"
  | "bot.unhidden"
  | "bot.pinned"
  | "bot.unpinned"
  | "bot.deleted"
  | "bot.callback_token_issued"
  | "bot.callback_token_revoked"
  | "bot.isolation_refused"
  | "bot.paused"
  | "bot.resumed"
  | "bot.reset"
  | "bot.notifications_changed"
  | "bot.follow_up_scheduled"
  | "bot.follow_up_cancelled"
  | "bot.handoff_stopped"
  | "agent.handoff_offered"
  | "agent.handoff_refused"
  | "agent.handoff_delivered"
  | "agent.handoff_failed"
  | "agent.handoff_retried"
  | "agent.escalated"
  | "agent.escalation_failed"
  | "routines.dispatch_refused"
  | "routines.run_requested"
  | "responsibility.triggered"
  | "approval.evaluated"
  | "approval.person_decided"
  | "approval.withdrawn"
  | "approval.rule_changed"
  | "approval.settings_changed"
  | "approval.rules_translated"
  | "approval.guidance_changed"
  | "capability.changed"
  | "capability.changes_translated"
  | "enterprise.setting_changed"
  | "auth.sessions_revoked"
  | "network_policy.changed"
  | "network_policy.removed"
  | "network_policy.translated"
  | "session.break_glass"
  | "person.provisioned"
  | "person.deprovisioned"
  | "person.reprovisioned"
  | "computer.terminated"
  | "computer.terminated_inactive"
  | "delivery.linked"
  | "delivery.unlinked"
  | "identity.linked"
  | "identity.unlinked"
  | "identity.link_retired"
  | "routine.created"
  | "routine.updated"
  | "routine.deleted"
  | "routine.enabled_changed"
  | "model.refused"
  | "recorder.bearer_refused"
  | "recorder.connected"
  | "recorder.connect_refused"
  | "recorder.revoked"
  | "recorder.sign_out_failed"
  | "recorder.trajectory_refused"
  | "learning.sharing_changed"
  | "learning.skill_opened"
  | "learning.skill_closed"
  | "learning.sharing_requested"
  | "learning.sharing_decided"
  | "bg_agent.registered"
  | "bg_agent.updated"
  | "bg_agent.deleted"
  | "bg_agent.token_rotated"
  | "bg_agent.grants_changed"
  | "bg_agent.dispatched"
  | "bg_agent.dispatch_refused"
  | "bg_agent.dispatch_failed"
  | "bg_agent.steered"
  | "bg_agent.replied"
  | "bg_agent.cancelled"
  | "bg_agent.permission_decided"
  | "bg_agent.callback_received"
  | "bg_agent.callback_refused"
  | "bg_agent.loop_breaker_tripped"
  | "bg_agent.budget_breaker_tripped"
  | "bg_agent.dial_refused"
  | "bg_agent.tos_refused";

export type PersistedAuditEventInput = {
  eventType: PersistedAuditEventType;
  targetType: string;
  targetId?: string;
  actorUserId?: string;
  initiator?: AuditInitiator;
  payload: Record<string, unknown>;
};

export type ApprovalPolicyOutcome = {
  behaviour: "allow" | "ask" | "hand_off" | "deny";
  source:
    | "safety"
    | "team_rule"
    | "personal_rule"
    | "auto_review"
    | "default"
    | "person_declined"
    | "conversation"
    | "task";
  reason: string;
  ruleId?: string;
  kind?: ActionKind;
  closed?: true;
  review?: {
    verdict: "proceed" | "needs_approval" | "hand_off";
    preApproved: boolean;
    reason: string;
    safety?: "none" | "credentials" | "security_settings" | "payments";
    failedClosed?: boolean;
  };
};

export type ApprovalAction = {
  actorId: string;
  botId: string;
  toolRef: string;
  effect: string;
  scope: string;
  args: unknown;
  target?: unknown;
  continuation?: ApprovalContinuation;
  ownConnectionRead?: true;
  destructive?: true;
  declined?: PersistedAuditEventInput;
  account?: string;
  runId: string;
  threadId: string;
  toolCallId: string;
  actionDigest: string;
  policy?: ApprovalPolicyOutcome;
  equivalence?: string;
  userTurns?: number;
};

/* ------------------------------------------------------------------------------------------------
 * Computer policy persisted column types
 * ---------------------------------------------------------------------------------------------- */

export type RuleLabel = { name: string; description: string };

/* ------------------------------------------------------------------------------------------------
 * Delivery persisted column types
 * ---------------------------------------------------------------------------------------------- */

export type ChatTransport = "slack" | "teams";
export type BindingTransport = ChatTransport | "sms";
export type DeliveryScope = {
  ownerUserId: string;
  channelId: string;
  agentId: string;
  threadId: string;
};
export type DeliveryKind = "reply" | "question" | "approval" | "attention";
export type DeliveryState =
  | "queued"
  | "running"
  | "accepted"
  | "sent"
  | "delivered"
  | "failed"
  | "unknown"
  | "opted_out";

/* ------------------------------------------------------------------------------------------------
 * Memory persisted column types
 * ---------------------------------------------------------------------------------------------- */

export type MemorySyncStatus = "idle" | "running" | "succeeded" | "error";
export type MemoryReviewState = "unreviewed" | "confirmed" | "edited";
export type MemoryFormedBy = "person" | "import" | "bot" | "intelligence";
export type MemoryScope = "user_global" | "bot_private";
export type MemoryKind = "semantic" | "procedural" | "episodic";

/* ------------------------------------------------------------------------------------------------
 * Passwords persisted column types
 * ---------------------------------------------------------------------------------------------- */

export type SignInStatus =
  | "pending"
  | "filling"
  | "code_required"
  | "taken_over"
  | "signed_in"
  | "failed"
  | "cancelled"
  | "expired";

export type SignInMethod = "typed" | "saved" | "takeover";

/* ------------------------------------------------------------------------------------------------
 * Proactive persisted column types
 * ---------------------------------------------------------------------------------------------- */

export type ProactiveRunStatus = "idle" | "running" | "succeeded" | "error";
export type SuggestionStatus = "open" | "dismissed" | "started" | "superseded";
export type ProactiveRunTrigger = "schedule" | "run_now";
export type ProactiveRunOutcome =
  | "running"
  | "quiet"
  | "raised"
  | "failed"
  | "skipped";
export type ProactiveSkipReason =
  | "off_admin"
  | "off_person"
  | "paused"
  | "capped"
  | "unreachable"
  | "no_sources"
  | "busy";

/* ------------------------------------------------------------------------------------------------
 * Responsibilities & Triggers persisted column types
 * ---------------------------------------------------------------------------------------------- */

export type ResponsibilitySource =
  | "manual"
  | "slack"
  | "github"
  | "schedule"
  | "connector"
  | "webhook"
  | "linear"
  | "sentry"
  | "pagerduty"
  | "email";

export type ResponsibilitySubscription = {
  source: ResponsibilitySource;
  eventType: string;
};

export type ResponsibilityContinuation = {
  waiting: HeadlessWaiting;
  response: unknown;
};

export type TriggerKind =
  | "webhook"
  | "github"
  | "linear"
  | "sentry"
  | "pagerduty"
  | "email"
  | "slack";

export type TriggerFilter = {
  eventTypes: string[];
  field?: {
    path: string;
    equals: string;
  };
};

export type TriggerConfig =
  | { kind: "webhook"; filter: TriggerFilter }
  | { kind: "github"; repository?: string; filter: TriggerFilter }
  | { kind: "linear"; filter: TriggerFilter }
  | { kind: "sentry"; filter: TriggerFilter }
  | { kind: "pagerduty"; filter: TriggerFilter }
  | { kind: "email"; allowedSenders: string[]; filter: TriggerFilter }
  | {
      kind: "slack";
      teamId: string;
      mode: "mention" | "phrase" | "reaction" | "message";
      phrases: string[];
      reactions: string[];
      channels: string[];
    };
