import { randomUUID } from "node:crypto";
import { asc, desc, type SQL, sql } from "drizzle-orm";
import { artifactRecords } from "../db/schema";
import {
  ArtifactValidationError,
  DEFAULT_RECORD_LIST_LIMIT,
  type ListRecordsOptions,
  MAX_RECORD_LIST_LIMIT,
  SCALAR_FIELD_RE,
} from "./types";
import {
  decodeCursor,
  encodeCursor,
  extractSchemaScalarFields,
  toPlainJsonObject,
  validatePlainJsonObject,
} from "./validation";

export function parseRecordId(id: string | undefined): string {
  if (id === undefined) return `rec_${randomUUID().replaceAll("-", "")}`;
  if (typeof id !== "string" || !id.trim() || id.length > 128) {
    throw new ArtifactValidationError(
      "Record id must be a non-empty string up to 128 characters.",
    );
  }
  return id.trim();
}

export function parseListRecordsOptions(options: ListRecordsOptions) {
  const rawLimit = options.limit ?? DEFAULT_RECORD_LIST_LIMIT;
  if (
    !Number.isInteger(rawLimit) ||
    rawLimit < 1 ||
    rawLimit > MAX_RECORD_LIST_LIMIT
  ) {
    throw new ArtifactValidationError(
      `limit must be an integer between 1 and ${MAX_RECORD_LIST_LIMIT}.`,
    );
  }
  const order = options.order ?? "desc";
  if (order !== "asc" && order !== "desc") {
    throw new ArtifactValidationError('order must be "asc" or "desc".');
  }
  const cleanFilter =
    options.filter !== undefined
      ? toPlainJsonObject(validatePlainJsonObject(options.filter, "filter"))
      : undefined;
  return {
    rawLimit,
    order,
    sortField: options.sort ?? "updated_at",
    cleanFilter,
  };
}

export type RecordSortMode =
  | "created_at"
  | "updated_at"
  | "scalar_text"
  | "scalar_num";

export function resolveSortMode(
  sortField: string,
  schemaJson: unknown,
): RecordSortMode {
  if (sortField === "created_at") return "created_at";
  if (sortField === "updated_at") return "updated_at";
  const schemaScalars = extractSchemaScalarFields(
    (schemaJson ?? {}) as Record<string, unknown>,
  );
  if (!SCALAR_FIELD_RE.test(sortField) || !schemaScalars.has(sortField)) {
    throw new ArtifactValidationError(
      `Sort field "${sortField}" is not allowlisted (use "created_at", "updated_at", or a schema-declared scalar field).`,
    );
  }
  const fieldType = schemaScalars.get(sortField);
  return fieldType === "number" || fieldType === "integer"
    ? "scalar_num"
    : "scalar_text";
}

export function buildRecordQueryExpressions(
  sortField: string,
  sortMode: RecordSortMode,
  order: "asc" | "desc",
) {
  const scalarTextExpr = sql<string>`COALESCE(${artifactRecords.dataJsonb} ->> ${sortField}, '')`;
  const scalarNumExpr = sql<number>`COALESCE(CASE WHEN (${artifactRecords.dataJsonb} ->> ${sortField}) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${artifactRecords.dataJsonb} ->> ${sortField})::double precision ELSE NULL END, 0)`;

  const dir = order === "desc" ? desc : asc;
  const orderByClauses =
    sortMode === "created_at"
      ? [dir(artifactRecords.createdAt), dir(artifactRecords.id)]
      : sortMode === "updated_at"
        ? [dir(artifactRecords.updatedAt), dir(artifactRecords.id)]
        : sortMode === "scalar_num"
          ? [dir(scalarNumExpr), dir(artifactRecords.id)]
          : [dir(scalarTextExpr), dir(artifactRecords.id)];

  return { scalarTextExpr, scalarNumExpr, orderByClauses };
}

export function buildCursorWhereClause(
  cursorRaw: string,
  sortMode: RecordSortMode,
  order: "asc" | "desc",
  scalarTextExpr: SQL<string>,
  scalarNumExpr: SQL<number>,
): SQL {
  const cur = decodeCursor(cursorRaw);
  if (sortMode === "created_at" || sortMode === "updated_at") {
    const tsCol =
      sortMode === "created_at"
        ? artifactRecords.createdAt
        : artifactRecords.updatedAt;
    const tsVal = new Date(String(cur.v));
    if (Number.isNaN(tsVal.getTime())) {
      throw new ArtifactValidationError("Invalid timestamp cursor.");
    }
    return order === "desc"
      ? sql`(${tsCol} < ${tsVal} OR (${tsCol} = ${tsVal} AND ${artifactRecords.id} < ${cur.id}))`
      : sql`(${tsCol} > ${tsVal} OR (${tsCol} = ${tsVal} AND ${artifactRecords.id} > ${cur.id}))`;
  }
  if (sortMode === "scalar_num") {
    const numVal = Number(cur.v);
    if (!Number.isFinite(numVal)) {
      throw new ArtifactValidationError("Invalid numeric cursor.");
    }
    return order === "desc"
      ? sql`(${scalarNumExpr} < ${numVal} OR (${scalarNumExpr} = ${numVal} AND ${artifactRecords.id} < ${cur.id}))`
      : sql`(${scalarNumExpr} > ${numVal} OR (${scalarNumExpr} = ${numVal} AND ${artifactRecords.id} > ${cur.id}))`;
  }
  const strVal = String(cur.v);
  return order === "desc"
    ? sql`(${scalarTextExpr} < ${strVal} OR (${scalarTextExpr} = ${strVal} AND ${artifactRecords.id} < ${cur.id}))`
    : sql`(${scalarTextExpr} > ${strVal} OR (${scalarTextExpr} = ${strVal} AND ${artifactRecords.id} > ${cur.id}))`;
}

export function encodeNextRecordCursor(
  last: typeof artifactRecords.$inferSelect,
  sortMode: RecordSortMode,
  sortField: string,
): string {
  let cursorVal: string | number;
  if (sortMode === "created_at") {
    cursorVal = last.createdAt.toISOString();
  } else if (sortMode === "updated_at") {
    cursorVal = last.updatedAt.toISOString();
  } else if (sortMode === "scalar_num") {
    const rawField = (last.dataJsonb as Record<string, unknown>)[sortField];
    const parsed =
      typeof rawField === "number"
        ? rawField
        : typeof rawField === "string" && /^-?[0-9]+(\.[0-9]+)?$/.test(rawField)
          ? Number(rawField)
          : 0;
    cursorVal = Number.isFinite(parsed) ? parsed : 0;
  } else {
    const rawField = (last.dataJsonb as Record<string, unknown>)[sortField];
    cursorVal =
      rawField === undefined || rawField === null ? "" : String(rawField);
  }
  return encodeCursor({ v: cursorVal, id: last.id });
}
