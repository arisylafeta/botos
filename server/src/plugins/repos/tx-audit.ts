import {
  type AuditInitiator,
  type AuditStore,
  redactAuditPayload,
} from "../../audit";
import { auditEvents } from "../../db/schema";
import type { Transaction } from "./types";

function initiatorColumns(initiator: AuditInitiator | undefined) {
  if (!initiator) {
    return { initiatorKind: "person" as const, initiatorId: null };
  }
  if (initiator.kind === "person" || initiator.kind === "deployment") {
    return { initiatorKind: initiator.kind, initiatorId: null };
  }
  return { initiatorKind: initiator.kind, initiatorId: initiator.id };
}

/** Strictly typed AuditStore bound to an active SQL transaction (zero casts). */
export function createTransactionAuditStore(
  transaction: Transaction,
): AuditStore {
  return {
    insert: async ({ initiator, ...event }) => {
      await transaction.insert(auditEvents).values({
        ...event,
        ...initiatorColumns(initiator),
        payload: redactAuditPayload(event.payload) as Record<string, unknown>,
      });
    },
  };
}
