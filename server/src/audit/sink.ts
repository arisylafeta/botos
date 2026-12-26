import type { AuditEventInput, AuditEventType } from "./events";
import { redactAuditPayload } from "./redact";

/**
 * Pure leaf audit sink interface — ZERO `db/` imports.
 *
 * Domain modules accept {@link AuditSink} rather than a database-backed store so they can
 * emit redacted audit records without coupling to PostgreSQL or Drizzle.
 */
export interface AuditEventRecord {
  readonly eventType: string;
  readonly actorId: string | null;
  readonly targetType?: string;
  readonly targetId?: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export type AuditStore = {
  insert: (event: AuditEventInput) => Promise<void>;
};

export interface AuditSink {
  record(event: AuditEventInput | AuditEventRecord): Promise<void>;
}

export async function recordAuditEvent(
  store: AuditStore,
  event: AuditEventInput,
): Promise<void> {
  await store.insert({
    ...event,
    payload: redactAuditPayload(event.payload) as Record<string, unknown>,
  });
}

function toAuditEventInput(
  event: AuditEventInput | AuditEventRecord,
): AuditEventInput {
  if ("actorId" in event) {
    return {
      eventType: event.eventType as AuditEventType,
      targetType: event.targetType ?? "system",
      ...(event.targetId !== undefined ? { targetId: event.targetId } : {}),
      ...(event.actorId !== null ? { actorUserId: event.actorId } : {}),
      payload: { ...event.payload },
    };
  }
  return event;
}

/**
 * Wrap an {@link AuditStore} as a narrow {@link AuditSink} that redacts every payload.
 */
export function auditSink(store: AuditStore): AuditSink {
  return {
    record: (event) => recordAuditEvent(store, toAuditEventInput(event)),
  };
}
