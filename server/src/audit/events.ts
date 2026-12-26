import type { AuditInitiator } from "@openbot/toolkit/initiator";

/**
 * Canonical audit event taxonomy, initiator vocabulary, and read/write wire contracts.
 *
 * Pure leaf module — zero database or runtime side-effect dependencies.
 */
export const auditEventTypes = [
  "configuration.changed",
  "credential.created",
  "credential.rotated",
  "credential.rotation_refused",
  "credential.revoked",
  "channel.routed",
  "delivery.received",
  "delivery.sent",
  "delivery.opted_out",
  "delivery.failed",
  "channel.deleted",
  "agent.dial_refused",
  "agent.stream_stalled",
  "agent.tool_limit_refused",
  "mcp.tools_discovered",
  "mcp.call_succeeded",
  "mcp.call_rejected",
  "mcp.call_failed",
  "mcp.callback_refused",
  "mcp.oauth_client_registered",
  "mcp.oauth_client_read_failed",
  "mcp.connection_verified",
  "mcp.account_connected",
  "mcp.authorization_unreconciled",
  "mcp.account_disconnected",
  "mcp.authorization_cancelled",
  "mcp.cancelled_grant_left_live",
  "mcp.account_mode_changed",
  "shared_use.requested",
  "shared_use.approved",
  "shared_use.declined",
  "shared_use.owner_approved",
  "shared_use.owner_withdrawn",
  "app_access.requested",
  "app_access.cancelled",
  "app_access.approved",
  "app_access.dismissed",
  "app_access.refused",
  "app_access.owner_granted",
  "app_access.owner_revoked",
  "plugin.grants_translated",
  "plugin.grants_changed",
  "computer.action_allowed",
  "computer.action_refused",
  "computer.action_failed",
  "computer.action_stopped",
  "computer.help_requested",
  "computer.help_cancelled",
  "computer.control_taken",
  "computer.control_released",
  "computer.secret_requested",
  "computer.secret_supplied",
  "computer.sign_in_requested",
  "computer.sign_in_code_requested",
  "computer.sign_in_completed",
  "computer.sign_in_failed",
  "computer.sign_in_cancelled",
  "password.saved",
  "password.deleted",
  "computer.stopped",
  "computer.reset",
  "computer.browser_cleared",
  "computer.updated",
  "computer.policy_loaded",
  "computer.policy_changed",
  "computer.policy_translated",
  "computer.isolation_loaded",
  "bot.declined",
  "component.granted",
  "component.revoked",
  "component.published",
  "component.unpublished",
  "component.draft_saved",
  "component.description_updated",
  "component.refused",
  "component.function_granted",
  "component.function_revoked",
  "component.function_called",
  "component.function_refused",
  "component.function_failed",
  "person.role_changed",
  "person.access_revoked",
  "person.access_restored",
  "audit.exported",
  "audit.asked",
  "what_if.asked",
  "what_if.checked",
  "session.signed_in",
  "session.refused",
  "person.admin_by_configuration",
  "identity_provider.registered",
  "identity_provider.removed",
  "bot.created",
  "bot.updated",
  "bot.duplicated",
  "bot.hidden",
  "bot.unhidden",
  "bot.pinned",
  "bot.unpinned",
  "bot.deleted",
  "bot.callback_token_issued",
  "bot.callback_token_revoked",
  "bot.isolation_refused",
  "bot.paused",
  "bot.resumed",
  "bot.reset",
  "bot.notifications_changed",
  "bot.follow_up_scheduled",
  "bot.follow_up_cancelled",
  "bot.handoff_stopped",
  "agent.handoff_offered",
  "agent.handoff_refused",
  "agent.handoff_delivered",
  "agent.handoff_failed",
  "agent.handoff_retried",
  "agent.escalated",
  "agent.escalation_failed",
  "routines.dispatch_refused",
  "routines.run_requested",
  "responsibility.triggered",
  "approval.evaluated",
  "approval.person_decided",
  "approval.withdrawn",
  "approval.rule_changed",
  "approval.settings_changed",
  "approval.rules_translated",
  "approval.guidance_changed",
  "capability.changed",
  "capability.changes_translated",
  "enterprise.setting_changed",
  "auth.sessions_revoked",
  "network_policy.changed",
  "network_policy.removed",
  "network_policy.translated",
  "session.break_glass",
  "person.provisioned",
  "person.deprovisioned",
  "person.reprovisioned",
  "computer.terminated",
  "computer.terminated_inactive",
  "delivery.linked",
  "delivery.unlinked",
  "identity.linked",
  "identity.unlinked",
  "identity.link_retired",
  "routine.created",
  "routine.updated",
  "routine.deleted",
  "routine.enabled_changed",
  "model.refused",
  "recorder.bearer_refused",
  "recorder.connected",
  "recorder.connect_refused",
  "recorder.revoked",
  "recorder.sign_out_failed",
  "recorder.trajectory_refused",
  "learning.sharing_changed",
  "learning.skill_opened",
  "learning.skill_closed",
  "learning.sharing_requested",
  "learning.sharing_decided",
  "bg_agent.registered",
  "bg_agent.updated",
  "bg_agent.deleted",
  "bg_agent.token_rotated",
  "bg_agent.grants_changed",
  "bg_agent.dispatched",
  "bg_agent.dispatch_refused",
  "bg_agent.dispatch_failed",
  "bg_agent.steered",
  "bg_agent.replied",
  "bg_agent.cancelled",
  "bg_agent.permission_decided",
  "bg_agent.callback_received",
  "bg_agent.callback_refused",
  "bg_agent.loop_breaker_tripped",
  "bg_agent.budget_breaker_tripped",
  "bg_agent.dial_refused",
  "bg_agent.tos_refused",
] as const;

export type AuditEventType = (typeof auditEventTypes)[number];

export type { AuditInitiator };

export const PERSON_INITIATOR: AuditInitiator = { kind: "person" };

/** The deployment acting as itself: at start-up, or refusing a caller it could not identify. */
export const DEPLOYMENT_INITIATOR: AuditInitiator = { kind: "deployment" };

/**
 * The initiator a hop from `fromBotId` runs under.
 * `origin` is always the root that started the first run in the chain, never an intermediate hop.
 */
export function handoffInitiator(
  fromBotId: string,
  source: AuditInitiator | undefined,
): AuditInitiator {
  const root = source ?? PERSON_INITIATOR;
  if (root.kind === "handoff") {
    return root.origin
      ? { kind: "handoff", id: fromBotId, origin: root.origin }
      : { kind: "handoff", id: fromBotId };
  }
  return { kind: "handoff", id: fromBotId, origin: root };
}

export const auditInitiatorKinds = [
  "person",
  "deployment",
  "routine",
  "responsibility",
  "memory",
  "handoff",
  "background_agent",
] as const;

export type AuditInitiatorKind = (typeof auditInitiatorKinds)[number];

export type AuditEventInput = {
  eventType: AuditEventType;
  targetType: string;
  targetId?: string;
  actorUserId?: string;
  /** Omitted means a person did it. */
  initiator?: AuditInitiator;
  payload: Record<string, unknown>;
};

export type AuditEvent = {
  id: string;
  actorUserId: string | null;
  /** Read back as written, not narrowed to the union. */
  initiatorKind: string;
  initiatorId: string | null;
  eventType: string;
  targetType: string;
  targetId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type AuditEventQuery = {
  cursor?: string;
  limit: number;
  eventType?: string;
  excludeEventType?: string;
  excludeCalls?: string;
  actorUserId?: string;
  initiatorKind?: string;
  targetType?: string;
  targetId?: string;
  bot?: string;
  app?: string;
  tool?: string;
  effect?: string;
  intent?: string;
  rule?: string;
  from?: string;
  to?: string;
};

export type AuditReader = {
  list: (query: AuditEventQuery) => Promise<{
    events: AuditEvent[];
    nextCursor?: string;
  }>;
};

/** One row as written, handed to anything that streams the trail elsewhere. */
export type AuditTapEvent = {
  id?: string;
  createdAt?: Date;
  runId?: string;
  threadId?: string;
  eventType: string;
  targetType: string;
  targetId?: string;
  actorUserId?: string;
  initiatorKind: string;
  initiatorId: string | null;
  payload: Record<string, unknown>;
};

export type AuditTap = (event: AuditTapEvent) => void;
