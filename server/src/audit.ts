/**
 * Backwards-compatible barrel for the audit subsystem (`server/src/audit/**`).
 *
 * New domain modules should import the DB-free leaf `AuditSink` from `./audit/sink`
 * directly rather than pulling in the database-backed store/reader through this barrel.
 */
export {
  type AuditEvent,
  type AuditEventInput,
  type AuditEventQuery,
  type AuditEventType,
  type AuditInitiator,
  type AuditInitiatorKind,
  type AuditReader,
  type AuditTap,
  type AuditTapEvent,
  auditEventTypes,
  auditInitiatorKinds,
  DEPLOYMENT_INITIATOR,
  handoffInitiator,
  PERSON_INITIATOR,
} from "./audit/events";
export {
  AUDIT_EXPORT_COLUMNS,
  AUDIT_EXPORT_MAX_ROWS,
  AUDIT_EXPORT_PAGE_SIZE,
  auditEventsToCsv,
  readAuditExportRows,
} from "./audit/export";
export {
  AuditQueryError,
  auditQueryFromUrl,
  createAuditReader,
} from "./audit/query";
export { redactAuditPayload } from "./audit/redact";
export {
  type AuditEventRecord,
  type AuditSink,
  type AuditStore,
  auditSink,
  recordAuditEvent,
} from "./audit/sink";
export { addAuditTap, createAuditStore } from "./audit/store";
