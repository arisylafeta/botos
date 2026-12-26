import type { AuditEvent, AuditInitiator } from "../../audit";
import { type PolicyContext, policyInitiator } from "../../computer/policy";
import { toolNameFor } from "./tool-helpers";
import { UNATTRIBUTED_ACTOR } from "./types";

export type AppCallFacts = {
  ref: string;
  botId: string;
  actorId: string;
  effect: "read" | "write";
  initiator?: AuditInitiator;
};

export function appCallPolicyContext(call: AppCallFacts): PolicyContext {
  const [server = "", ...rest] = call.ref.split("/");
  return {
    tool: { name: toolNameFor(call.ref) },
    bot: { id: call.botId },
    actor: { id: call.actorId },
    page: { url: "", host: "" },
    element: { ref: "", role: "", name: "", type: "" },
    key: "",
    file: { path: "", name: "", extension: "" },
    command: "",
    intent: call.effect === "write" ? "write_tool" : "read_tool",
    mcp: { server, tool: rest.join("/"), effect: call.effect },
    initiator: policyInitiator(call.initiator),
  };
}

export const APP_CALL_EVENT_TYPES = [
  "mcp.call_succeeded",
  "mcp.call_failed",
  "mcp.call_rejected",
] as const;

export function initiatorFromColumns(
  event: Pick<AuditEvent, "initiatorKind" | "initiatorId">,
): AuditInitiator | undefined {
  const kind = event.initiatorKind;
  if (kind === "person" || kind === "deployment") return { kind };
  if (
    kind !== "routine" &&
    kind !== "responsibility" &&
    kind !== "memory" &&
    kind !== "handoff"
  ) {
    return undefined;
  }
  return event.initiatorId ? { kind, id: event.initiatorId } : undefined;
}

export type RecordedAppCall = AppCallFacts & {
  allowed: boolean;
  attempt?: string;
  decisionRow: boolean;
};

export function appCallFromAuditRow(event: AuditEvent): RecordedAppCall | null {
  if (!(APP_CALL_EVENT_TYPES as readonly string[]).includes(event.eventType)) {
    return null;
  }
  const payload = event.payload ?? {};
  const decision = payload.decision as { allowed?: unknown } | undefined;
  const effect = payload.effect;
  if (typeof decision?.allowed !== "boolean") return null;
  if (effect !== "read" && effect !== "write") return null;
  if (typeof payload.bot !== "string") return null;

  const ref =
    event.targetId?.includes("/") === true
      ? event.targetId
      : typeof payload.server === "string" && typeof payload.tool === "string"
        ? `${payload.server}/${payload.tool}`
        : null;
  if (!ref) return null;

  const actor = typeof payload.actor === "string" ? payload.actor : "";
  const initiator = initiatorFromColumns(event);
  return {
    ref,
    botId: payload.bot,
    actorId: actor === UNATTRIBUTED_ACTOR ? "" : actor,
    effect,
    ...(initiator ? { initiator } : {}),
    allowed: decision.allowed,
    ...(typeof payload.attempt === "string"
      ? { attempt: payload.attempt }
      : {}),
    decisionRow:
      decision.allowed ||
      (event.eventType === "mcp.call_rejected" &&
        payload.refusal === undefined),
  };
}
