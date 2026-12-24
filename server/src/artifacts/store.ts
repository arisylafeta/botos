import { randomUUID } from "node:crypto";
import { normalizeArtifactIconName } from "@openbot/shared/artifact-icons";
import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  type ArtifactKind,
  type ArtifactRuntimeError,
  type ArtifactVisibility,
  artifactCollections,
  artifactRecords,
  artifactVersions,
  channelArtifactPins,
  channelMemberships,
  workspaceArtifacts,
} from "../db/schema";

export const MAX_SOURCE_BYTES = 512 * 1024;
export const MAX_STATE_BYTES = 512 * 1024;
export const MAX_RECORD_BYTES = 64 * 1024;
export const MAX_COLLECTIONS_PER_ARTIFACT = 25;
export const MAX_RECORDS_PER_ARTIFACT = 10_000;
export const MAX_ERRORS_PER_ARTIFACT = 20;
export const MAX_ERROR_MESSAGE_CHARS = 2_000;
export const MAX_ERROR_SOURCE_CHARS = 256;
export const MAX_BATCH_IDS = 64;
export const MAX_EDITS_PER_VERSION = 100;
export const MAX_RECORD_LIST_LIMIT = 200;
export const DEFAULT_RECORD_LIST_LIMIT = 50;

export const COLLECTION_SLUG_RE = /^[a-z][a-z0-9_]{0,47}$/;
export const SCALAR_FIELD_RE = /^[a-z][a-z0-9_]{0,47}$/;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SCALAR_SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean"]);

export type ArtifactScope = {
  organizationId: string;
  actorUserId: string;
};

export class ArtifactNotFoundError extends Error {
  constructor(message = "Artifact not found.") {
    super(message);
    this.name = "ArtifactNotFoundError";
  }
}

export class ArtifactForbiddenError extends Error {
  constructor(message = "You are not allowed to perform this action.") {
    super(message);
    this.name = "ArtifactForbiddenError";
  }
}

export class ArtifactValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactValidationError";
  }
}

export class ArtifactPayloadTooLargeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactPayloadTooLargeError";
  }
}

export class ArtifactLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactLimitError";
  }
}

export class ArtifactConflictError extends Error {
  readonly current: ArtifactRecordRow;
  constructor(message: string, current: ArtifactRecordRow) {
    super(message);
    this.name = "ArtifactConflictError";
    this.current = current;
  }
}

export type ArtifactSummary = {
  id: string;
  organizationId: string;
  ownerUserId: string;
  originChannelId: string | null;
  originBotId: string | null;
  kind: ArtifactKind;
  title: string;
  icon: string | null;
  visibility: ArtifactVisibility;
  latestVersion: number;
  stateRevision: number;
  errorCount: number;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ArtifactCollectionRecord = {
  id: string;
  artifactId: string;
  name: string;
  label: string;
  schema: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type ArtifactSnapshot = ArtifactSummary & {
  version: number;
  sourceText: string;
  state: Record<string, unknown>;
  errors: ArtifactRuntimeError[];
  collections: ArtifactCollectionRecord[];
};

export type ArtifactRecordRow = {
  id: string;
  artifactId: string;
  collectionName: string;
  data: Record<string, unknown>;
  revision: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ArtifactEditPatch = {
  old: string;
  new: string;
};

export type CreateArtifactInput = {
  kind: ArtifactKind;
  title: string;
  icon?: string | null;
  visibility?: ArtifactVisibility;
  sourceText: string;
  state?: Record<string, unknown>;
  collections?: Array<{
    name: string;
    label: string;
    schema?: Record<string, unknown>;
  }>;
  originChannelId?: string | null;
  originBotId?: string | null;
  pinToChannel?: boolean;
};

export type ListRecordsOptions = {
  filter?: Record<string, unknown>;
  sort?: string;
  order?: "asc" | "desc";
  limit?: number;
  cursor?: string;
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
function toPlainJsonObject(
  value: Record<string, unknown>,
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function assertByteCap(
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

function validateSlug(name: string, label = "Collection name"): string {
  if (typeof name !== "string" || !COLLECTION_SLUG_RE.test(name)) {
    throw new ArtifactValidationError(
      `${label} must match ${COLLECTION_SLUG_RE.source}.`,
    );
  }
  return name;
}

function validateKind(kind: unknown): ArtifactKind {
  if (kind !== "widget" && kind !== "doc" && kind !== "sheet") {
    throw new ArtifactValidationError(
      'Artifact kind must be "widget", "doc", or "sheet".',
    );
  }
  return kind;
}

function validateVisibility(visibility: unknown): ArtifactVisibility {
  if (visibility !== "private" && visibility !== "workspace") {
    throw new ArtifactValidationError(
      'Artifact visibility must be "private" or "workspace".',
    );
  }
  return visibility;
}

function validateTitle(title: unknown): string {
  if (typeof title !== "string" || !title.trim() || title.trim().length > 200) {
    throw new ArtifactValidationError(
      "Artifact title must be a non-empty string up to 200 characters.",
    );
  }
  return title.trim();
}

/**
 * Extracts allowlisted scalar field names and their scalar type from a collection's `schema_json`.
 * Supports JSON Schema `{ properties: { foo: { type: "number" } } }`,
 * `{ fields: [{ name: "foo", type: "string" }] }`, or flat `{ foo: { type: "string" } }`.
 */
export function extractSchemaScalarFields(
  schema: Record<string, unknown> | null | undefined,
): Map<string, "string" | "number" | "integer" | "boolean"> {
  const out = new Map<string, "string" | "number" | "integer" | "boolean">();
  if (!schema || typeof schema !== "object") return out;

  const maybeProps = (schema as { properties?: unknown }).properties;
  if (
    maybeProps &&
    typeof maybeProps === "object" &&
    !Array.isArray(maybeProps)
  ) {
    for (const [key, def] of Object.entries(
      maybeProps as Record<string, unknown>,
    )) {
      if (!SCALAR_FIELD_RE.test(key)) continue;
      const t =
        def && typeof def === "object"
          ? (def as { type?: unknown }).type
          : undefined;
      if (typeof t === "string" && SCALAR_SCHEMA_TYPES.has(t)) {
        out.set(key, t as "string" | "number" | "integer" | "boolean");
      }
    }
  }

  const maybeFields = (schema as { fields?: unknown }).fields;
  if (Array.isArray(maybeFields)) {
    for (const entry of maybeFields) {
      if (!entry || typeof entry !== "object") continue;
      const name = (entry as { name?: unknown }).name;
      const type = (entry as { type?: unknown }).type;
      if (
        typeof name === "string" &&
        SCALAR_FIELD_RE.test(name) &&
        typeof type === "string" &&
        SCALAR_SCHEMA_TYPES.has(type)
      ) {
        out.set(name, type as "string" | "number" | "integer" | "boolean");
      }
    }
  }

  for (const [key, def] of Object.entries(schema)) {
    if (
      key === "properties" ||
      key === "fields" ||
      !SCALAR_FIELD_RE.test(key)
    ) {
      continue;
    }
    if (def && typeof def === "object" && !Array.isArray(def)) {
      const t = (def as { type?: unknown }).type;
      if (typeof t === "string" && SCALAR_SCHEMA_TYPES.has(t)) {
        out.set(key, t as "string" | "number" | "integer" | "boolean");
      }
    }
  }

  return out;
}

type RecordCursor = {
  v: string | number;
  id: string;
};

function encodeCursor(cursor: RecordCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(raw: string): RecordCursor {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    ) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      typeof (parsed as { id?: unknown }).id !== "string" ||
      !(
        typeof (parsed as { v?: unknown }).v === "string" ||
        (typeof (parsed as { v?: unknown }).v === "number" &&
          Number.isFinite((parsed as { v: number }).v))
      )
    ) {
      throw new Error("Invalid cursor shape");
    }
    return {
      v: (parsed as { v: string | number }).v,
      id: (parsed as { id: string }).id,
    };
  } catch {
    throw new ArtifactValidationError("Invalid pagination cursor.");
  }
}

function artifactAccessWhere(scope: ArtifactScope, artifactId?: string) {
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

function toSummary(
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

function toCollection(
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

function toRecordRow(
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

export type ArtifactStore = {
  listArtifacts: (
    scope: ArtifactScope,
    options?: {
      kind?: ArtifactKind;
      channelId?: string;
      includeArchived?: boolean;
      limit?: number;
    },
  ) => Promise<ArtifactSummary[]>;
  createArtifact: (
    scope: ArtifactScope,
    input: CreateArtifactInput,
  ) => Promise<ArtifactSnapshot>;
  getArtifact: (
    scope: ArtifactScope,
    artifactId: string,
    options?: { version?: number },
  ) => Promise<ArtifactSnapshot | null>;
  getPinnedChannelId?: (
    scope: ArtifactScope,
    artifactId: string,
  ) => Promise<string | null>;
  getVersionSource: (
    scope: ArtifactScope,
    artifactId: string,
    version: number,
  ) => Promise<{
    artifactId: string;
    version: number;
    kind: ArtifactKind;
    title: string;
    sourceText: string;
  } | null>;
  updateArtifactMetadata: (
    scope: ArtifactScope,
    artifactId: string,
    input: {
      title?: string;
      icon?: string | null;
      visibility?: ArtifactVisibility;
      archived?: boolean;
    },
  ) => Promise<ArtifactSummary>;
  createVersion: (
    scope: ArtifactScope,
    artifactId: string,
    input: { sourceText: string } | { edits: ArtifactEditPatch[] },
  ) => Promise<{
    artifactId: string;
    kind: ArtifactKind;
    icon: string | null;
    version: number;
    sourceText: string;
    updatedAt: string;
  }>;
  patchState: (
    scope: ArtifactScope,
    artifactId: string,
    input: { patch: Record<string, unknown>; batchId?: string },
  ) => Promise<{
    state: Record<string, unknown>;
    revision: number;
    batchId: string | null;
    deduplicated: boolean;
  }>;
  appendError: (
    scope: ArtifactScope,
    artifactId: string,
    input: {
      message: string;
      line?: number | null;
      col?: number | null;
      source?: string | null;
      stack?: string | null;
    },
  ) => Promise<{
    error: ArtifactRuntimeError;
    errors: ArtifactRuntimeError[];
    count: number;
  }>;
  getErrors: (
    scope: ArtifactScope,
    artifactId: string,
  ) => Promise<{
    artifactId: string;
    latestVersion: number;
    errors: ArtifactRuntimeError[];
  }>;
  pinArtifact: (
    scope: ArtifactScope,
    artifactId: string,
    channelId: string,
    position?: number,
  ) => Promise<{ channelId: string; artifactId: string; position: number }>;
  unpinArtifact: (
    scope: ArtifactScope,
    artifactId: string,
    channelId: string,
  ) => Promise<{ channelId: string; artifactId: string; unpinned: boolean }>;
  defineCollection: (
    scope: ArtifactScope,
    artifactId: string,
    input: { name: string; label: string; schema?: Record<string, unknown> },
  ) => Promise<ArtifactCollectionRecord>;
  listCollections: (
    scope: ArtifactScope,
    artifactId: string,
  ) => Promise<ArtifactCollectionRecord[]>;
  listRecords: (
    scope: ArtifactScope,
    artifactId: string,
    collectionName: string,
    options?: ListRecordsOptions,
  ) => Promise<{ records: ArtifactRecordRow[]; nextCursor: string | null }>;
  insertRecord: (
    scope: ArtifactScope,
    artifactId: string,
    collectionName: string,
    input: { data: Record<string, unknown>; id?: string },
  ) => Promise<ArtifactRecordRow>;
  updateRecord: (
    scope: ArtifactScope,
    artifactId: string,
    collectionName: string,
    recordId: string,
    input: {
      data: Record<string, unknown>;
      baseRevision: number;
      merge?: boolean;
    },
  ) => Promise<ArtifactRecordRow>;
  deleteRecord: (
    scope: ArtifactScope,
    artifactId: string,
    collectionName: string,
    recordId: string,
  ) => Promise<{ deleted: true; id: string }>;
};

export function createArtifactStore(database: Database): ArtifactStore {
  async function verifyChannelMembership(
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

  return {
    async listArtifacts(scope, options = {}) {
      const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
      const conditions = [artifactAccessWhere(scope)];
      if (options.kind) {
        conditions.push(
          eq(workspaceArtifacts.kind, validateKind(options.kind)),
        );
      }
      if (!options.includeArchived) {
        conditions.push(sql`${workspaceArtifacts.archivedAt} IS NULL`);
      }

      if (options.channelId) {
        const member = await verifyChannelMembership(
          database,
          options.channelId,
          scope.actorUserId,
        );
        if (!member) {
          return [];
        }
        const rows = await database
          .select({ artifact: workspaceArtifacts })
          .from(channelArtifactPins)
          .innerJoin(
            workspaceArtifacts,
            eq(channelArtifactPins.artifactId, workspaceArtifacts.id),
          )
          .where(
            and(
              eq(channelArtifactPins.channelId, options.channelId),
              ...conditions,
            ),
          )
          .orderBy(
            asc(channelArtifactPins.position),
            desc(workspaceArtifacts.updatedAt),
          )
          .limit(limit);
        return rows.map((r) => toSummary(r.artifact));
      }

      const rows = await database
        .select()
        .from(workspaceArtifacts)
        .where(and(...conditions))
        .orderBy(desc(workspaceArtifacts.updatedAt))
        .limit(limit);
      return rows.map(toSummary);
    },

    async createArtifact(scope, input) {
      const kind = validateKind(input.kind);
      const title = validateTitle(input.title);
      const visibility =
        input.visibility === undefined
          ? "private"
          : validateVisibility(input.visibility);
      const icon =
        input.icon === undefined || input.icon === null
          ? null
          : typeof input.icon === "string"
            ? normalizeArtifactIconName(input.icon)
            : (() => {
                throw new ArtifactValidationError("Icon must be a string.");
              })();

      if (typeof input.sourceText !== "string") {
        throw new ArtifactValidationError("sourceText must be a string.");
      }
      assertByteCap(input.sourceText, MAX_SOURCE_BYTES, "Artifact source");

      const initialState =
        input.state !== undefined
          ? toPlainJsonObject(mergeStateSafe({}, input.state, "state"))
          : {};
      assertByteCap(
        JSON.stringify(initialState),
        MAX_STATE_BYTES,
        "Artifact state",
      );

      const collectionsInput = input.collections ?? [];
      if (collectionsInput.length > MAX_COLLECTIONS_PER_ARTIFACT) {
        throw new ArtifactLimitError(
          `An artifact can have at most ${MAX_COLLECTIONS_PER_ARTIFACT} collections.`,
        );
      }
      const seenCollectionNames = new Set<string>();
      const preparedCollections = collectionsInput.map((col) => {
        const name = validateSlug(col.name, "Collection name");
        if (seenCollectionNames.has(name)) {
          throw new ArtifactValidationError(
            `Duplicate collection name "${name}".`,
          );
        }
        seenCollectionNames.add(name);
        if (
          typeof col.label !== "string" ||
          !col.label.trim() ||
          col.label.trim().length > 120
        ) {
          throw new ArtifactValidationError(
            `Collection "${name}" label must be 1..120 characters.`,
          );
        }
        const schema =
          col.schema !== undefined
            ? toPlainJsonObject(
                validatePlainJsonObject(
                  col.schema,
                  `collections.${name}.schema`,
                ),
              )
            : {};
        return { name, label: col.label.trim(), schema };
      });

      const artifactId = `art_${randomUUID().replaceAll("-", "")}`;
      const now = new Date();

      return database.transaction(async (tx) => {
        let verifiedChannelId: string | null = null;
        if (input.originChannelId) {
          const isMember = await verifyChannelMembership(
            tx,
            input.originChannelId,
            scope.actorUserId,
          );
          if (!isMember) {
            throw new ArtifactNotFoundError("Channel not found.");
          }
          verifiedChannelId = input.originChannelId;
        }

        const [created] = await tx
          .insert(workspaceArtifacts)
          .values({
            id: artifactId,
            organizationId: scope.organizationId,
            ownerUserId: scope.actorUserId,
            originChannelId: verifiedChannelId,
            originBotId: input.originBotId ?? null,
            kind,
            title,
            icon,
            visibility,
            latestVersion: 1,
            stateJsonb: initialState,
            stateRevision: Object.keys(initialState).length > 0 ? 1 : 0,
            lastBatchIds: [],
            errorsJsonb: [],
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        if (!created) {
          throw new Error("Failed to insert workspace_artifacts row.");
        }

        await tx.insert(artifactVersions).values({
          artifactId,
          version: 1,
          sourceText: input.sourceText,
          createdBy: scope.actorUserId,
          createdAt: now,
        });

        const insertedCollections: ArtifactCollectionRecord[] = [];
        for (const col of preparedCollections) {
          const [colRow] = await tx
            .insert(artifactCollections)
            .values({
              id: `col_${randomUUID().replaceAll("-", "")}`,
              artifactId,
              name: col.name,
              label: col.label,
              schemaJson: col.schema,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          if (colRow) insertedCollections.push(toCollection(colRow));
        }

        if (input.pinToChannel && verifiedChannelId) {
          await tx
            .insert(channelArtifactPins)
            .values({
              channelId: verifiedChannelId,
              artifactId,
              position: 0,
              pinnedAt: now,
            })
            .onConflictDoNothing();
        }

        return {
          ...toSummary(created),
          version: 1,
          sourceText: input.sourceText,
          state: initialState,
          errors: [],
          collections: insertedCollections,
        };
      });
    },

    async getPinnedChannelId(scope, artifactId) {
      const [row] = await database
        .select({ channelId: channelArtifactPins.channelId })
        .from(channelArtifactPins)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channelArtifactPins.channelId),
            eq(channelMemberships.userId, scope.actorUserId),
          ),
        )
        .where(eq(channelArtifactPins.artifactId, artifactId))
        .orderBy(desc(channelArtifactPins.pinnedAt))
        .limit(1);
      return row?.channelId ?? null;
    },

    async getArtifact(scope, artifactId, options = {}) {
      const [artifact] = await database
        .select()
        .from(workspaceArtifacts)
        .where(artifactAccessWhere(scope, artifactId))
        .limit(1);
      if (!artifact) return null;

      const targetVersion = options.version ?? artifact.latestVersion;
      if (!Number.isInteger(targetVersion) || targetVersion < 1) {
        return null;
      }

      const [[versionRow], collections] = await Promise.all([
        database
          .select()
          .from(artifactVersions)
          .where(
            and(
              eq(artifactVersions.artifactId, artifactId),
              eq(artifactVersions.version, targetVersion),
            ),
          )
          .limit(1),
        database
          .select()
          .from(artifactCollections)
          .where(eq(artifactCollections.artifactId, artifactId))
          .orderBy(asc(artifactCollections.name)),
      ]);

      if (!versionRow) return null;

      return {
        ...toSummary(artifact),
        version: versionRow.version,
        sourceText: versionRow.sourceText,
        state: (artifact.stateJsonb ?? {}) as Record<string, unknown>,
        errors: Array.isArray(artifact.errorsJsonb) ? artifact.errorsJsonb : [],
        collections: collections.map(toCollection),
      };
    },

    async getVersionSource(scope, artifactId, version) {
      if (!Number.isInteger(version) || version < 1) return null;
      const [row] = await database
        .select({
          artifactId: workspaceArtifacts.id,
          kind: workspaceArtifacts.kind,
          title: workspaceArtifacts.title,
          version: artifactVersions.version,
          sourceText: artifactVersions.sourceText,
        })
        .from(workspaceArtifacts)
        .innerJoin(
          artifactVersions,
          and(
            eq(artifactVersions.artifactId, workspaceArtifacts.id),
            eq(artifactVersions.version, version),
          ),
        )
        .where(artifactAccessWhere(scope, artifactId))
        .limit(1);

      return row ?? null;
    },

    async updateArtifactMetadata(scope, artifactId, input) {
      return database.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .for("update")
          .limit(1);
        if (!existing) {
          throw new ArtifactNotFoundError();
        }

        const updates: Partial<typeof workspaceArtifacts.$inferInsert> = {
          updatedAt: new Date(),
        };

        if (input.title !== undefined) {
          updates.title = validateTitle(input.title);
        }
        if (input.icon !== undefined) {
          if (input.icon === null) {
            updates.icon = null;
          } else if (typeof input.icon === "string") {
            updates.icon = normalizeArtifactIconName(input.icon);
          } else {
            throw new ArtifactValidationError("Icon must be a string or null.");
          }
        }
        if (input.visibility !== undefined) {
          const nextVisibility = validateVisibility(input.visibility);
          if (
            nextVisibility !== existing.visibility &&
            existing.ownerUserId !== scope.actorUserId
          ) {
            throw new ArtifactForbiddenError(
              "Only the artifact owner can change visibility.",
            );
          }
          updates.visibility = nextVisibility;
        }
        if (input.archived !== undefined) {
          if (existing.ownerUserId !== scope.actorUserId) {
            throw new ArtifactForbiddenError(
              "Only the artifact owner can archive or restore an artifact.",
            );
          }
          updates.archivedAt = input.archived ? new Date() : null;
        }

        const [updated] = await tx
          .update(workspaceArtifacts)
          .set(updates)
          .where(eq(workspaceArtifacts.id, artifactId))
          .returning();
        if (!updated) throw new ArtifactNotFoundError();
        return toSummary(updated);
      });
    },

    async createVersion(scope, artifactId, input) {
      return database.transaction(async (tx) => {
        const [artifact] = await tx
          .select()
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .for("update")
          .limit(1);
        if (!artifact) {
          throw new ArtifactNotFoundError();
        }

        let nextSource: string;
        if ("edits" in input) {
          const [latest] = await tx
            .select({ sourceText: artifactVersions.sourceText })
            .from(artifactVersions)
            .where(
              and(
                eq(artifactVersions.artifactId, artifactId),
                eq(artifactVersions.version, artifact.latestVersion),
              ),
            )
            .limit(1);
          if (!latest) {
            throw new ArtifactNotFoundError();
          }
          nextSource = applyExactOnceEdits(latest.sourceText, input.edits);
        } else {
          if (typeof input.sourceText !== "string") {
            throw new ArtifactValidationError("sourceText must be a string.");
          }
          nextSource = input.sourceText;
        }

        assertByteCap(nextSource, MAX_SOURCE_BYTES, "Artifact source");

        const nextVersion = artifact.latestVersion + 1;
        const now = new Date();

        await tx.insert(artifactVersions).values({
          artifactId,
          version: nextVersion,
          sourceText: nextSource,
          createdBy: scope.actorUserId,
          createdAt: now,
        });

        await tx
          .update(workspaceArtifacts)
          .set({
            latestVersion: nextVersion,
            errorsJsonb: [],
            updatedAt: now,
          })
          .where(eq(workspaceArtifacts.id, artifactId));

        return {
          artifactId,
          kind: artifact.kind as ArtifactKind,
          icon: normalizeArtifactIconName(artifact.icon),
          version: nextVersion,
          sourceText: nextSource,
          updatedAt: now.toISOString(),
        };
      });
    },

    async patchState(scope, artifactId, input) {
      // Validate recursively before acquiring DB row lock.
      validatePlainJsonObject(input.patch, "patch");
      let batchId: string | null = null;
      if (input.batchId !== undefined) {
        if (
          typeof input.batchId !== "string" ||
          !input.batchId.trim() ||
          input.batchId.length > 128
        ) {
          throw new ArtifactValidationError(
            "batchId must be a non-empty string up to 128 characters.",
          );
        }
        batchId = input.batchId.trim();
      }

      return database.transaction(async (tx) => {
        const [artifact] = await tx
          .select()
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .for("update")
          .limit(1);
        if (!artifact) {
          throw new ArtifactNotFoundError();
        }

        const existingBatchIds = Array.isArray(artifact.lastBatchIds)
          ? artifact.lastBatchIds
          : [];
        const existingState = (artifact.stateJsonb ?? {}) as Record<
          string,
          unknown
        >;

        if (batchId && existingBatchIds.includes(batchId)) {
          return {
            state: existingState,
            revision: Number(artifact.stateRevision),
            batchId,
            deduplicated: true,
          };
        }

        const mergedNullProto = mergeStateSafe(
          existingState,
          input.patch,
          "patch",
        );
        const serialized = JSON.stringify(mergedNullProto);
        assertByteCap(serialized, MAX_STATE_BYTES, "Artifact state");
        const nextState = JSON.parse(serialized) as Record<string, unknown>;

        const nextRevision = Number(artifact.stateRevision) + 1;
        const nextBatchIds = batchId
          ? [...existingBatchIds, batchId].slice(-MAX_BATCH_IDS)
          : existingBatchIds;

        await tx
          .update(workspaceArtifacts)
          .set({
            stateJsonb: nextState,
            stateRevision: nextRevision,
            lastBatchIds: nextBatchIds,
            updatedAt: new Date(),
          })
          .where(eq(workspaceArtifacts.id, artifactId));

        return {
          state: nextState,
          revision: nextRevision,
          batchId,
          deduplicated: false,
        };
      });
    },

    async appendError(scope, artifactId, input) {
      if (typeof input.message !== "string" || !input.message.trim()) {
        throw new ArtifactValidationError("Error message is required.");
      }
      const message = input.message.trim().slice(0, MAX_ERROR_MESSAGE_CHARS);
      const line =
        typeof input.line === "number" && Number.isFinite(input.line)
          ? Math.trunc(input.line)
          : null;
      const col =
        typeof input.col === "number" && Number.isFinite(input.col)
          ? Math.trunc(input.col)
          : null;
      const source =
        typeof input.source === "string" && input.source.trim()
          ? input.source.trim().slice(0, MAX_ERROR_SOURCE_CHARS)
          : null;
      const stack =
        typeof input.stack === "string" && input.stack.trim()
          ? input.stack.trim().slice(0, MAX_ERROR_MESSAGE_CHARS)
          : null;
      const nowIso = new Date().toISOString();

      return database.transaction(async (tx) => {
        const [artifact] = await tx
          .select()
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .for("update")
          .limit(1);
        if (!artifact) {
          throw new ArtifactNotFoundError();
        }

        const current: ArtifactRuntimeError[] = Array.isArray(
          artifact.errorsJsonb,
        )
          ? [...artifact.errorsJsonb]
          : [];

        const existingIdx = current.findIndex(
          (entry) => entry.message === message && (entry.line ?? null) === line,
        );

        let recorded: ArtifactRuntimeError;
        const prev = existingIdx >= 0 ? current[existingIdx] : undefined;
        if (prev) {
          recorded = {
            ...prev,
            col: col ?? prev.col,
            source: source ?? prev.source,
            ...(stack ? { stack } : {}),
            count: (prev.count ?? 1) + 1,
            lastSeenAt: nowIso,
          };
          current.splice(existingIdx, 1);
          current.push(recorded);
        } else {
          recorded = {
            message,
            line,
            col,
            source,
            ...(stack ? { stack } : {}),
            count: 1,
            firstSeenAt: nowIso,
            lastSeenAt: nowIso,
          };
          current.push(recorded);
        }

        const bounded = current.slice(-MAX_ERRORS_PER_ARTIFACT);

        await tx
          .update(workspaceArtifacts)
          .set({
            errorsJsonb: bounded,
            updatedAt: new Date(),
          })
          .where(eq(workspaceArtifacts.id, artifactId));

        return {
          error: recorded,
          errors: bounded,
          count: bounded.length,
        };
      });
    },

    async getErrors(scope, artifactId) {
      const [artifact] = await database
        .select({
          id: workspaceArtifacts.id,
          latestVersion: workspaceArtifacts.latestVersion,
          errorsJsonb: workspaceArtifacts.errorsJsonb,
        })
        .from(workspaceArtifacts)
        .where(artifactAccessWhere(scope, artifactId))
        .limit(1);
      if (!artifact) {
        throw new ArtifactNotFoundError();
      }
      return {
        artifactId: artifact.id,
        latestVersion: artifact.latestVersion,
        errors: Array.isArray(artifact.errorsJsonb) ? artifact.errorsJsonb : [],
      };
    },

    async pinArtifact(scope, artifactId, channelId, position = 0) {
      if (typeof channelId !== "string" || !channelId.trim()) {
        throw new ArtifactValidationError("channelId is required.");
      }
      const pos = Number.isInteger(position) ? position : 0;

      return database.transaction(async (tx) => {
        const [artifact] = await tx
          .select({ id: workspaceArtifacts.id })
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .limit(1);
        if (!artifact) {
          throw new ArtifactNotFoundError();
        }
        const isMember = await verifyChannelMembership(
          tx,
          channelId,
          scope.actorUserId,
        );
        if (!isMember) {
          throw new ArtifactNotFoundError("Channel not found.");
        }

        await tx
          .insert(channelArtifactPins)
          .values({
            channelId,
            artifactId,
            position: pos,
            pinnedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [
              channelArtifactPins.channelId,
              channelArtifactPins.artifactId,
            ],
            set: { position: pos, pinnedAt: new Date() },
          });

        return { channelId, artifactId, position: pos };
      });
    },

    async unpinArtifact(scope, artifactId, channelId) {
      return database.transaction(async (tx) => {
        const [artifact] = await tx
          .select({ id: workspaceArtifacts.id })
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .limit(1);
        if (!artifact) {
          throw new ArtifactNotFoundError();
        }
        const isMember = await verifyChannelMembership(
          tx,
          channelId,
          scope.actorUserId,
        );
        if (!isMember) {
          throw new ArtifactNotFoundError("Channel not found.");
        }

        const deleted = await tx
          .delete(channelArtifactPins)
          .where(
            and(
              eq(channelArtifactPins.channelId, channelId),
              eq(channelArtifactPins.artifactId, artifactId),
            ),
          )
          .returning({ artifactId: channelArtifactPins.artifactId });

        return { channelId, artifactId, unpinned: deleted.length > 0 };
      });
    },

    async defineCollection(scope, artifactId, input) {
      const name = validateSlug(input.name, "Collection name");
      if (
        typeof input.label !== "string" ||
        !input.label.trim() ||
        input.label.trim().length > 120
      ) {
        throw new ArtifactValidationError(
          "Collection label must be a non-empty string up to 120 characters.",
        );
      }
      const label = input.label.trim();
      const schema =
        input.schema !== undefined
          ? toPlainJsonObject(validatePlainJsonObject(input.schema, "schema"))
          : {};
      assertByteCap(
        JSON.stringify(schema),
        MAX_RECORD_BYTES,
        "Collection schema",
      );

      return database.transaction(async (tx) => {
        const [artifact] = await tx
          .select({ id: workspaceArtifacts.id })
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .for("update")
          .limit(1);
        if (!artifact) {
          throw new ArtifactNotFoundError();
        }

        const [existing] = await tx
          .select()
          .from(artifactCollections)
          .where(
            and(
              eq(artifactCollections.artifactId, artifactId),
              eq(artifactCollections.name, name),
            ),
          )
          .limit(1);

        const now = new Date();
        if (existing) {
          const [updated] = await tx
            .update(artifactCollections)
            .set({ label, schemaJson: schema, updatedAt: now })
            .where(eq(artifactCollections.id, existing.id))
            .returning();
          if (!updated) throw new ArtifactNotFoundError();
          return toCollection(updated);
        }

        const [countRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(artifactCollections)
          .where(eq(artifactCollections.artifactId, artifactId));
        if ((countRow?.count ?? 0) >= MAX_COLLECTIONS_PER_ARTIFACT) {
          throw new ArtifactLimitError(
            `An artifact can have at most ${MAX_COLLECTIONS_PER_ARTIFACT} collections.`,
          );
        }

        const [created] = await tx
          .insert(artifactCollections)
          .values({
            id: `col_${randomUUID().replaceAll("-", "")}`,
            artifactId,
            name,
            label,
            schemaJson: schema,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        if (!created) throw new Error("Failed to create collection.");
        return toCollection(created);
      });
    },

    async listCollections(scope, artifactId) {
      const [artifact] = await database
        .select({ id: workspaceArtifacts.id })
        .from(workspaceArtifacts)
        .where(artifactAccessWhere(scope, artifactId))
        .limit(1);
      if (!artifact) {
        throw new ArtifactNotFoundError();
      }
      const rows = await database
        .select()
        .from(artifactCollections)
        .where(eq(artifactCollections.artifactId, artifactId))
        .orderBy(asc(artifactCollections.name));
      return rows.map(toCollection);
    },

    async listRecords(scope, artifactId, collectionName, options = {}) {
      validateSlug(collectionName, "Collection name");

      const [collection] = await database
        .select({
          id: artifactCollections.id,
          name: artifactCollections.name,
          schemaJson: artifactCollections.schemaJson,
        })
        .from(artifactCollections)
        .innerJoin(
          workspaceArtifacts,
          eq(artifactCollections.artifactId, workspaceArtifacts.id),
        )
        .where(
          and(
            artifactAccessWhere(scope, artifactId),
            eq(artifactCollections.name, collectionName),
          ),
        )
        .limit(1);
      if (!collection) {
        throw new ArtifactNotFoundError();
      }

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

      const sortField = options.sort ?? "updated_at";
      const schemaScalars = extractSchemaScalarFields(
        (collection.schemaJson ?? {}) as Record<string, unknown>,
      );

      let sortMode: "created_at" | "updated_at" | "scalar_text" | "scalar_num";
      if (sortField === "created_at") {
        sortMode = "created_at";
      } else if (sortField === "updated_at") {
        sortMode = "updated_at";
      } else {
        if (!SCALAR_FIELD_RE.test(sortField) || !schemaScalars.has(sortField)) {
          throw new ArtifactValidationError(
            `Sort field "${sortField}" is not allowlisted (use "created_at", "updated_at", or a schema-declared scalar field).`,
          );
        }
        const fieldType = schemaScalars.get(sortField);
        sortMode =
          fieldType === "number" || fieldType === "integer"
            ? "scalar_num"
            : "scalar_text";
      }

      const whereClauses = [
        eq(artifactRecords.artifactId, artifactId),
        eq(artifactRecords.collectionName, collectionName),
      ];

      // Closed exact-match JSON containment filter hitting `artifact_records_data_gin_idx`.
      // Cast via `::text::jsonb` so Bun's SQL driver binds a plain text string rather than
      // double-encoding a string into a JSONB string literal.
      if (options.filter !== undefined) {
        const cleanFilter = toPlainJsonObject(
          validatePlainJsonObject(options.filter, "filter"),
        );
        if (Object.keys(cleanFilter).length > 0) {
          whereClauses.push(
            sql`${artifactRecords.dataJsonb} @> (${JSON.stringify(cleanFilter)}::text)::jsonb`,
          );
        }
      }

      const scalarTextExpr = sql<string>`COALESCE(${artifactRecords.dataJsonb} ->> ${sortField}, '')`;
      const scalarNumExpr = sql<number>`COALESCE(CASE WHEN (${artifactRecords.dataJsonb} ->> ${sortField}) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${artifactRecords.dataJsonb} ->> ${sortField})::double precision ELSE NULL END, 0)`;

      if (options.cursor) {
        const cur = decodeCursor(options.cursor);
        if (sortMode === "created_at" || sortMode === "updated_at") {
          const tsCol =
            sortMode === "created_at"
              ? artifactRecords.createdAt
              : artifactRecords.updatedAt;
          const tsVal = new Date(String(cur.v));
          if (Number.isNaN(tsVal.getTime())) {
            throw new ArtifactValidationError("Invalid timestamp cursor.");
          }
          whereClauses.push(
            order === "desc"
              ? sql`(${tsCol} < ${tsVal} OR (${tsCol} = ${tsVal} AND ${artifactRecords.id} < ${cur.id}))`
              : sql`(${tsCol} > ${tsVal} OR (${tsCol} = ${tsVal} AND ${artifactRecords.id} > ${cur.id}))`,
          );
        } else if (sortMode === "scalar_num") {
          const numVal = Number(cur.v);
          if (!Number.isFinite(numVal)) {
            throw new ArtifactValidationError("Invalid numeric cursor.");
          }
          whereClauses.push(
            order === "desc"
              ? sql`(${scalarNumExpr} < ${numVal} OR (${scalarNumExpr} = ${numVal} AND ${artifactRecords.id} < ${cur.id}))`
              : sql`(${scalarNumExpr} > ${numVal} OR (${scalarNumExpr} = ${numVal} AND ${artifactRecords.id} > ${cur.id}))`,
          );
        } else {
          const strVal = String(cur.v);
          whereClauses.push(
            order === "desc"
              ? sql`(${scalarTextExpr} < ${strVal} OR (${scalarTextExpr} = ${strVal} AND ${artifactRecords.id} < ${cur.id}))`
              : sql`(${scalarTextExpr} > ${strVal} OR (${scalarTextExpr} = ${strVal} AND ${artifactRecords.id} > ${cur.id}))`,
          );
        }
      }

      const orderByClauses =
        sortMode === "created_at"
          ? order === "desc"
            ? [desc(artifactRecords.createdAt), desc(artifactRecords.id)]
            : [asc(artifactRecords.createdAt), asc(artifactRecords.id)]
          : sortMode === "updated_at"
            ? order === "desc"
              ? [desc(artifactRecords.updatedAt), desc(artifactRecords.id)]
              : [asc(artifactRecords.updatedAt), asc(artifactRecords.id)]
            : sortMode === "scalar_num"
              ? order === "desc"
                ? [desc(scalarNumExpr), desc(artifactRecords.id)]
                : [asc(scalarNumExpr), asc(artifactRecords.id)]
              : order === "desc"
                ? [desc(scalarTextExpr), desc(artifactRecords.id)]
                : [asc(scalarTextExpr), asc(artifactRecords.id)];

      const rows = await database
        .select()
        .from(artifactRecords)
        .where(and(...whereClauses))
        .orderBy(...orderByClauses)
        .limit(rawLimit + 1);

      const hasMore = rows.length > rawLimit;
      const pageRows = hasMore ? rows.slice(0, rawLimit) : rows;
      const records = pageRows.map(toRecordRow);

      let nextCursor: string | null = null;
      const last = hasMore ? pageRows[pageRows.length - 1] : undefined;
      if (last) {
        let cursorVal: string | number;
        if (sortMode === "created_at") {
          cursorVal = last.createdAt.toISOString();
        } else if (sortMode === "updated_at") {
          cursorVal = last.updatedAt.toISOString();
        } else if (sortMode === "scalar_num") {
          const rawField = (last.dataJsonb as Record<string, unknown>)[
            sortField
          ];
          const parsed =
            typeof rawField === "number"
              ? rawField
              : typeof rawField === "string" &&
                  /^-?[0-9]+(\.[0-9]+)?$/.test(rawField)
                ? Number(rawField)
                : 0;
          cursorVal = Number.isFinite(parsed) ? parsed : 0;
        } else {
          const rawField = (last.dataJsonb as Record<string, unknown>)[
            sortField
          ];
          cursorVal =
            rawField === undefined || rawField === null ? "" : String(rawField);
        }
        nextCursor = encodeCursor({ v: cursorVal, id: last.id });
      }

      return { records, nextCursor };
    },

    async insertRecord(scope, artifactId, collectionName, input) {
      validateSlug(collectionName, "Collection name");
      const cleanData = toPlainJsonObject(
        validatePlainJsonObject(input.data, "data"),
      );
      assertByteCap(JSON.stringify(cleanData), MAX_RECORD_BYTES, "Record data");

      const recordId =
        input.id !== undefined
          ? (() => {
              if (
                typeof input.id !== "string" ||
                !input.id.trim() ||
                input.id.length > 128
              ) {
                throw new ArtifactValidationError(
                  "Record id must be a non-empty string up to 128 characters.",
                );
              }
              return input.id.trim();
            })()
          : `rec_${randomUUID().replaceAll("-", "")}`;

      return database.transaction(async (tx) => {
        const [artifact] = await tx
          .select({ id: workspaceArtifacts.id })
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .for("update")
          .limit(1);
        if (!artifact) {
          throw new ArtifactNotFoundError();
        }

        const [collection] = await tx
          .select({ id: artifactCollections.id })
          .from(artifactCollections)
          .where(
            and(
              eq(artifactCollections.artifactId, artifactId),
              eq(artifactCollections.name, collectionName),
            ),
          )
          .limit(1);
        if (!collection) {
          throw new ArtifactNotFoundError();
        }

        const [countRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(artifactRecords)
          .where(eq(artifactRecords.artifactId, artifactId));
        if ((countRow?.count ?? 0) >= MAX_RECORDS_PER_ARTIFACT) {
          throw new ArtifactLimitError(
            `An artifact can have at most ${MAX_RECORDS_PER_ARTIFACT} records.`,
          );
        }

        const now = new Date();
        const [created] = await tx
          .insert(artifactRecords)
          .values({
            id: recordId,
            artifactId,
            collectionName,
            dataJsonb: cleanData,
            revision: 1,
            createdBy: scope.actorUserId,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .returning();
        if (!created) {
          const [existing] = await tx
            .select()
            .from(artifactRecords)
            .where(
              and(
                eq(artifactRecords.id, recordId),
                eq(artifactRecords.artifactId, artifactId),
                eq(artifactRecords.collectionName, collectionName),
              ),
            )
            .limit(1);
          if (!existing) {
            throw new Error("Failed to insert artifact record.");
          }
          throw new ArtifactConflictError(
            `Record "${recordId}" already exists in collection "${collectionName}".`,
            toRecordRow(existing),
          );
        }
        return toRecordRow(created);
      });
    },

    async updateRecord(scope, artifactId, collectionName, recordId, input) {
      validateSlug(collectionName, "Collection name");
      if (
        typeof input.baseRevision !== "number" ||
        !Number.isInteger(input.baseRevision) ||
        input.baseRevision < 1
      ) {
        throw new ArtifactValidationError(
          "baseRevision is required and must be a positive integer.",
        );
      }
      const validatedData = validatePlainJsonObject(input.data, "data");

      return database.transaction(async (tx) => {
        const [artifact] = await tx
          .select({ id: workspaceArtifacts.id })
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .limit(1);
        if (!artifact) {
          throw new ArtifactNotFoundError();
        }

        const [existing] = await tx
          .select()
          .from(artifactRecords)
          .where(
            and(
              eq(artifactRecords.id, recordId),
              eq(artifactRecords.artifactId, artifactId),
              eq(artifactRecords.collectionName, collectionName),
            ),
          )
          .for("update")
          .limit(1);
        if (!existing) {
          throw new ArtifactNotFoundError("Record not found.");
        }

        const nextDataNullProto = input.merge
          ? mergeStateSafe(existing.dataJsonb, validatedData, "data")
          : validatedData;
        const serialized = JSON.stringify(nextDataNullProto);
        assertByteCap(serialized, MAX_RECORD_BYTES, "Record data");
        const nextData = JSON.parse(serialized) as Record<string, unknown>;

        const [updated] = await tx
          .update(artifactRecords)
          .set({
            dataJsonb: nextData,
            revision: sql`${artifactRecords.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(artifactRecords.id, recordId),
              eq(artifactRecords.artifactId, artifactId),
              eq(artifactRecords.collectionName, collectionName),
              eq(artifactRecords.revision, input.baseRevision),
            ),
          )
          .returning();

        if (!updated) {
          const [latest] = await tx
            .select()
            .from(artifactRecords)
            .where(
              and(
                eq(artifactRecords.id, recordId),
                eq(artifactRecords.artifactId, artifactId),
                eq(artifactRecords.collectionName, collectionName),
              ),
            )
            .limit(1);
          if (!latest) {
            throw new ArtifactNotFoundError("Record not found.");
          }
          throw new ArtifactConflictError(
            `Record revision conflict (expected ${input.baseRevision}, current is ${Number(latest.revision)}).`,
            toRecordRow(latest),
          );
        }

        return toRecordRow(updated);
      });
    },

    async deleteRecord(scope, artifactId, collectionName, recordId) {
      validateSlug(collectionName, "Collection name");
      return database.transaction(async (tx) => {
        const [artifact] = await tx
          .select({ id: workspaceArtifacts.id })
          .from(workspaceArtifacts)
          .where(artifactAccessWhere(scope, artifactId))
          .limit(1);
        if (!artifact) {
          throw new ArtifactNotFoundError();
        }

        const deleted = await tx
          .delete(artifactRecords)
          .where(
            and(
              eq(artifactRecords.id, recordId),
              eq(artifactRecords.artifactId, artifactId),
              eq(artifactRecords.collectionName, collectionName),
            ),
          )
          .returning({ id: artifactRecords.id });
        if (deleted.length === 0) {
          throw new ArtifactNotFoundError("Record not found.");
        }
        return { deleted: true as const, id: recordId };
      });
    },
  };
}
