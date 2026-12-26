import { and, eq, or } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  type ArtifactKind,
  type ArtifactVisibility,
  type artifactCollections,
  type artifactRecords,
  channelMemberships,
  workspaceArtifacts,
} from "../db/schema";
import {
  type ArtifactCollectionRecord,
  type ArtifactEditPatch,
  ArtifactPayloadTooLargeError,
  type ArtifactRecordRow,
  type ArtifactScope,
  type ArtifactSummary,
  ArtifactValidationError,
  COLLECTION_SLUG_RE,
  MAX_EDITS_PER_VERSION,
  SCALAR_FIELD_RE,
} from "./types";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

type ScalarSchemaType = "string" | "number" | "integer" | "boolean";

function isScalarSchemaType(value: unknown): value is ScalarSchemaType {
  return (
    value === "string" ||
    value === "number" ||
    value === "integer" ||
    value === "boolean"
  );
}

export type RecordCursor = {
  v: string | number;
  id: string;
};

/**
 * Recursively validates a JSON value at every object/array depth, rejecting
 * `__proto__`, `constructor`, and `prototype` keys and non-plain objects.
 * Returns a clean cloned structure with null-prototype objects during construction
 * (or plain objects safe from prototype pollution).
 */
export function validateAndSanitizeJson(
  value: unknown,
  path = "$",
  depth = 0,
): unknown {
  if (depth > 64) {
    throw new ArtifactValidationError(`JSON nesting too deep at ${path}.`);
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ArtifactValidationError(
        `Non-finite number is not allowed at ${path}.`,
      );
    }
    return value;
  }
  if (Array.isArray(value)) {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new ArtifactValidationError(`Forbidden key "${key}" at ${path}.`);
      }
    }
    return value.map((item, idx) =>
      validateAndSanitizeJson(item, `${path}[${idx}]`, depth + 1),
    );
  }
  if (typeof value === "object") {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      throw new ArtifactValidationError(
        `Expected a plain JSON object at ${path}.`,
      );
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new ArtifactValidationError(
        `Symbol keys are not allowed at ${path}.`,
      );
    }
    const clean = Object.create(null) as Record<string, unknown>;
    const obj = value as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(obj)) {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new ArtifactValidationError(
          `Forbidden key "${key}" at ${path}.${key}.`,
        );
      }
      const entry = obj[key];
      if (entry === undefined) continue;
      clean[key] = validateAndSanitizeJson(entry, `${path}.${key}`, depth + 1);
    }
    return clean;
  }
  throw new ArtifactValidationError(`Unsupported JSON value at ${path}.`);
}

/** Validates that `value` is a plain JSON object and recursively free of prototype-polluting keys. */
export function validatePlainJsonObject(
  value: unknown,
  label = "object",
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ArtifactValidationError(`Expected ${label} to be a JSON object.`);
  }
  return validateAndSanitizeJson(value, label) as Record<string, unknown>;
}

/**
 * Safely merges a validated plain-object `patch` onto a null-prototype copy of `base`.
 * Rejects non-plain-object root replacements and any nested prototype-polluting keys.
 */
export function mergeStateSafe(
  base: unknown,
  patch: unknown,
  label = "patch",
): Record<string, unknown> {
  const safePatch = validatePlainJsonObject(patch, label);
  const merged = Object.create(null) as Record<string, unknown>;

  if (base && typeof base === "object" && !Array.isArray(base)) {
    const baseObj = base as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(baseObj)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const val = baseObj[key];
      if (val === undefined) continue;
      merged[key] = val;
    }
  }

  for (const key of Object.getOwnPropertyNames(safePatch)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new ArtifactValidationError(`Forbidden key "${key}" in ${label}.`);
    }
    merged[key] = safePatch[key];
  }

  return merged;
}

/** Converts a null-prototype tree into ordinary JSON-serializable plain objects (guaranteed safe). */
export function toPlainJsonObject(
  value: Record<string, unknown>,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

export function assertByteCap(
  serialized: string,
  maxBytes: number,
  label: string,
): void {
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > maxBytes) {
    throw new ArtifactPayloadTooLargeError(
      `${label} exceeds the ${maxBytes} byte limit (${bytes} bytes).`,
    );
  }
}

/**
 * Applies 1..100 exact-once `{ old, new }` edits sequentially.
 * Refuses if any `old` matches 0 or >1 times. Uses slice concatenation (no `$&` interpolation).
 */
export function applyExactOnceEdits(
  sourceText: string,
  edits: readonly ArtifactEditPatch[],
): string {
  if (
    !Array.isArray(edits) ||
    edits.length < 1 ||
    edits.length > MAX_EDITS_PER_VERSION
  ) {
    throw new ArtifactValidationError(
      `Edits must contain between 1 and ${MAX_EDITS_PER_VERSION} replacements.`,
    );
  }
  let current = sourceText;
  for (let i = 0; i < edits.length; i += 1) {
    const edit = edits[i];
    if (
      !edit ||
      typeof edit.old !== "string" ||
      edit.old.length === 0 ||
      typeof edit.new !== "string"
    ) {
      throw new ArtifactValidationError(
        `Edit #${i + 1} must provide a non-empty "old" string and a "new" string.`,
      );
    }
    const firstIdx = current.indexOf(edit.old);
    if (firstIdx === -1) {
      throw new ArtifactValidationError(
        `Edit #${i + 1} failed: "old" snippet matched 0 times.`,
      );
    }
    const secondIdx = current.indexOf(edit.old, firstIdx + 1);
    if (secondIdx !== -1) {
      throw new ArtifactValidationError(
        `Edit #${i + 1} failed: "old" snippet matched more than once (must match exactly once).`,
      );
    }
    current =
      current.slice(0, firstIdx) +
      edit.new +
      current.slice(firstIdx + edit.old.length);
  }
  return current;
}

export function validateSlug(name: string, label = "Collection name"): string {
  if (typeof name !== "string" || !COLLECTION_SLUG_RE.test(name)) {
    throw new ArtifactValidationError(
      `${label} must match ${COLLECTION_SLUG_RE.source}.`,
    );
  }
  return name;
}

export function validateKind(kind: unknown): ArtifactKind {
  if (kind !== "widget" && kind !== "doc" && kind !== "sheet") {
    throw new ArtifactValidationError(
      'Artifact kind must be "widget", "doc", or "sheet".',
    );
  }
  return kind;
}

export function validateVisibility(visibility: unknown): ArtifactVisibility {
  if (visibility !== "private" && visibility !== "workspace") {
    throw new ArtifactValidationError(
      'Artifact visibility must be "private" or "workspace".',
    );
  }
  return visibility;
}

export function validateTitle(title: unknown): string {
  if (typeof title !== "string" || !title.trim() || title.trim().length > 200) {
    throw new ArtifactValidationError(
      "Artifact title must be a non-empty string up to 200 characters.",
    );
  }
  return title.trim();
}

function recordScalarEntry(
  out: Map<string, ScalarSchemaType>,
  key: unknown,
  def: unknown,
): void {
  if (typeof key !== "string" || !SCALAR_FIELD_RE.test(key)) return;
  if (!def || typeof def !== "object" || Array.isArray(def)) return;
  const t = (def as { type?: unknown }).type;
  if (isScalarSchemaType(t)) out.set(key, t);
}

/**
 * Extracts allowlisted scalar field names and their scalar type from a collection's `schema_json`.
 * Supports JSON Schema `{ properties: { foo: { type: "number" } } }`,
 * `{ fields: [{ name: "foo", type: "string" }] }`, or flat `{ foo: { type: "string" } }`.
 */
export function extractSchemaScalarFields(
  schema: Record<string, unknown> | null | undefined,
): Map<string, ScalarSchemaType> {
  const out = new Map<string, ScalarSchemaType>();
  if (!schema || typeof schema !== "object") return out;

  const maybeProps = (schema as { properties?: unknown }).properties;
  if (
    maybeProps &&
    typeof maybeProps === "object" &&
    !Array.isArray(maybeProps)
  ) {
    for (const [key, def] of Object.entries(maybeProps)) {
      recordScalarEntry(out, key, def);
    }
  }

  const maybeFields = (schema as { fields?: unknown }).fields;
  if (Array.isArray(maybeFields)) {
    for (const entry of maybeFields) {
      if (!entry || typeof entry !== "object") continue;
      recordScalarEntry(out, (entry as { name?: unknown }).name, entry);
    }
  }

  for (const [key, def] of Object.entries(schema)) {
    if (key === "properties" || key === "fields") continue;
    recordScalarEntry(out, key, def);
  }

  return out;
}

export function encodeCursor(cursor: RecordCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

export function decodeCursor(raw: string): RecordCursor {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Invalid cursor shape");
    }
    const { v, id } = parsed as { v?: unknown; id?: unknown };
    const validV =
      typeof v === "string" || (typeof v === "number" && Number.isFinite(v));
    if (typeof id !== "string" || !validV) {
      throw new Error("Invalid cursor shape");
    }
    return { v, id };
  } catch {
    throw new ArtifactValidationError("Invalid pagination cursor.");
  }
}

export function artifactAccessWhere(scope: ArtifactScope, artifactId?: string) {
  const access = and(
    eq(workspaceArtifacts.organizationId, scope.organizationId),
    or(
      eq(workspaceArtifacts.ownerUserId, scope.actorUserId),
      eq(workspaceArtifacts.visibility, "workspace"),
    ),
  );
  return artifactId
    ? and(eq(workspaceArtifacts.id, artifactId), access)
    : access;
}

export function toSummary(
  row: typeof workspaceArtifacts.$inferSelect,
): ArtifactSummary {
  return {
    id: row.id,
    organizationId: row.organizationId,
    ownerUserId: row.ownerUserId,
    originChannelId: row.originChannelId,
    originBotId: row.originBotId,
    kind: row.kind,
    title: row.title,
    icon: row.icon,
    visibility: row.visibility,
    latestVersion: row.latestVersion,
    stateRevision: Number(row.stateRevision),
    errorCount: Array.isArray(row.errorsJsonb) ? row.errorsJsonb.length : 0,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCollection(
  row: typeof artifactCollections.$inferSelect,
): ArtifactCollectionRecord {
  return {
    id: row.id,
    artifactId: row.artifactId,
    name: row.name,
    label: row.label,
    schema: (row.schemaJson ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toRecordRow(
  row: typeof artifactRecords.$inferSelect,
): ArtifactRecordRow {
  return {
    id: row.id,
    artifactId: row.artifactId,
    collectionName: row.collectionName,
    data: (row.dataJsonb ?? {}) as Record<string, unknown>,
    revision: Number(row.revision),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function verifyChannelMembership(
  tx: Pick<Database, "select">,
  channelId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ channelId: channelMemberships.channelId })
    .from(channelMemberships)
    .where(
      and(
        eq(channelMemberships.channelId, channelId),
        eq(channelMemberships.userId, userId),
      ),
    )
    .limit(1);
  return Boolean(row);
}
