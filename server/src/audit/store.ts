import { currentApprovalContext } from "@openbot/toolkit/continuation";
import type { Database } from "../db/client";
import { auditEvents } from "../db/schema";
import type { AuditInitiator, AuditTap } from "./events";
import { redactAuditPayload } from "./redact";
import type { AuditStore } from "./sink";

function initiatorColumns(initiator: AuditInitiator | undefined) {
  if (!initiator) {
    return { initiatorKind: "person" as const, initiatorId: null };
  }
  if (initiator.kind === "person" || initiator.kind === "deployment") {
    return { initiatorKind: initiator.kind, initiatorId: null };
  }
  return { initiatorKind: initiator.kind, initiatorId: initiator.id };
}

const auditTaps = new Set<AuditTap>();

/**
 * Hear every row after it is written: OpenTelemetry/SIEM exporters and Action Recording.
 *
 * Fires only after the insert succeeded; a throwing tap is logged and ignored so streaming
 * a row can never fail writing it.
 */
export function addAuditTap(tap: AuditTap): () => void {
  auditTaps.add(tap);
  return () => auditTaps.delete(tap);
}

export function createAuditStore(database: Database): AuditStore {
  return {
    insert: async ({ initiator, ...event }) => {
      const row = {
        ...event,
        ...initiatorColumns(initiator),
        payload: redactAuditPayload(event.payload) as Record<string, unknown>,
      };
      const [persisted] = await database
        .insert(auditEvents)
        .values(row)
        .returning({ id: auditEvents.id, createdAt: auditEvents.createdAt });
      for (const tap of auditTaps) {
        try {
          const run = currentApprovalContext();
          tap({
            ...row,
            ...persisted,
            ...(run ? { runId: run.runId, threadId: run.threadId } : {}),
          });
        } catch (error) {
          console.error(
            JSON.stringify({
              type: "audit-tap-failed",
              eventType: row.eventType,
              error: String(error),
            }),
          );
        }
      }
    },
  };
}
