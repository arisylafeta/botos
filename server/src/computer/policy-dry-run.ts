import type { AuditEvent } from "../audit";
import type { ActionPolicy, PolicyContext } from "./policy";

export const REPLAYABLE_EVENT_TYPES = [
  "computer.action_allowed",
  "computer.action_refused",
  "mcp.call_succeeded",
  "mcp.call_failed",
  "mcp.call_rejected",
] as const;

export const REPLAYABLE_TARGET_TYPES = ["computer", "mcp_tool"] as const;

export type DryRunChange = {
  id: string;
  createdAt: string;
  kind: "computer" | "app";
  action: string;
  bot: string;
  page: string;
  element: { role: string; name: string } | null;
  command: string | null;
  file: string | null;
  initiator: PolicyContext["initiator"];
  was: "allowed" | "refused";
  would: "allowed" | "refused";
  rule: string | null;
  reason: string;
};

export type DryRunReport = {
  scanned: number;
  wouldRefuse: number;
  wouldAllow: number;
  unchanged: number;
  changes: DryRunChange[];
};

export function contextFromAuditPayload(
  _payload: Record<string, unknown>,
  _botId?: string,
  _actorId?: string,
  _initiator?: unknown,
): PolicyContext | null {
  return null;
}

export function dryRunAgainstHistory(
  _policy: ActionPolicy,
  _events: readonly AuditEvent[],
): DryRunReport {
  return {
    scanned: 0,
    wouldRefuse: 0,
    wouldAllow: 0,
    unchanged: 0,
    changes: [],
  };
}
