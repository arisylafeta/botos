import type { AuditEvent, AuditEventQuery, AuditReader } from "./events";

/**
 * RFC 4180 CSV export for the admin audit trail (OWASP formula-injection safe).
 *
 * Pure leaf module — zero database dependencies.
 */
export const AUDIT_EXPORT_MAX_ROWS = 5_000;
export const AUDIT_EXPORT_PAGE_SIZE = 500;

export const AUDIT_EXPORT_COLUMNS = [
  "id",
  "createdAt",
  "eventType",
  "actorUserId",
  "initiatorKind",
  "initiatorId",
  "targetType",
  "targetId",
  "decisionAllowed",
  "decisionRule",
  "bot",
  "payload",
] as const;

function toCsvCell(value: string): string {
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (
    text.includes('"') ||
    text.includes(",") ||
    text.includes("\n") ||
    text.includes("\r")
  ) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

function auditEventToCsvRow(event: AuditEvent): string {
  const payload = event.payload ?? {};
  const decision = (payload.decision ?? {}) as {
    allowed?: unknown;
    rule?: unknown;
  };
  const cells = [
    event.id,
    event.createdAt,
    event.eventType,
    event.actorUserId ?? "",
    event.initiatorKind ?? "",
    event.initiatorId ?? "",
    event.targetType ?? "",
    event.targetId ?? "",
    typeof decision.allowed === "boolean" ? String(decision.allowed) : "",
    typeof decision.rule === "string" ? decision.rule : "",
    typeof payload.bot === "string" ? payload.bot : "",
    JSON.stringify(payload),
  ];
  return cells.map(toCsvCell).join(",");
}

export function auditEventsToCsv(events: AuditEvent[]): string {
  const header = AUDIT_EXPORT_COLUMNS.join(",");
  if (events.length === 0) return `${header}\n`;
  return `${header}\n${events.map(auditEventToCsvRow).join("\n")}\n`;
}

export async function readAuditExportRows(
  reader: AuditReader,
  baseQuery: AuditEventQuery,
  options?: { maxRows?: number; pageSize?: number },
): Promise<{ events: AuditEvent[]; truncated: boolean }> {
  const maxRows = options?.maxRows ?? AUDIT_EXPORT_MAX_ROWS;
  const pageSize = options?.pageSize ?? AUDIT_EXPORT_PAGE_SIZE;
  const { cursor: _paging, limit: _limit, ...filters } = baseQuery;
  const events: AuditEvent[] = [];
  let cursor: string | undefined;
  let truncated = false;
  for (;;) {
    const page = await reader.list({ ...filters, limit: pageSize, cursor });
    for (const event of page.events) {
      if (events.length >= maxRows) {
        truncated = true;
        return { events, truncated };
      }
      events.push(event);
    }
    if (!page.nextCursor) return { events, truncated };
    cursor = page.nextCursor;
  }
}
