import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  artifactCollections,
  artifactRecords,
  workspaceArtifacts,
} from "../db/schema";
import {
  buildCursorWhereClause,
  buildRecordQueryExpressions,
  encodeNextRecordCursor,
  parseListRecordsOptions,
  parseRecordId,
  resolveSortMode,
} from "./record-query";
import {
  ArtifactConflictError,
  ArtifactLimitError,
  ArtifactNotFoundError,
  type ArtifactScope,
  type ArtifactStore,
  ArtifactValidationError,
  MAX_COLLECTIONS_PER_ARTIFACT,
  MAX_RECORD_BYTES,
  MAX_RECORDS_PER_ARTIFACT,
} from "./types";
import {
  artifactAccessWhere,
  assertByteCap,
  mergeStateSafe,
  toCollection,
  toPlainJsonObject,
  toRecordRow,
  validatePlainJsonObject,
  validateSlug,
} from "./validation";

export type ArtifactCollectionsStore = Pick<
  ArtifactStore,
  | "defineCollection"
  | "listCollections"
  | "listRecords"
  | "insertRecord"
  | "updateRecord"
  | "deleteRecord"
>;

function recordKeyWhere(
  artifactId: string,
  collectionName: string,
  recordId: string,
) {
  return and(
    eq(artifactRecords.id, recordId),
    eq(artifactRecords.artifactId, artifactId),
    eq(artifactRecords.collectionName, collectionName),
  );
}

async function selectRecord(
  tx: Pick<Database, "select">,
  artifactId: string,
  collectionName: string,
  recordId: string,
  forUpdate = false,
) {
  const base = tx
    .select()
    .from(artifactRecords)
    .where(recordKeyWhere(artifactId, collectionName, recordId));
  const [row] = await (forUpdate ? base.for("update") : base).limit(1);
  return row;
}

async function findCollection(
  tx: Pick<Database, "select">,
  artifactId: string,
  name: string,
) {
  const [row] = await tx
    .select()
    .from(artifactCollections)
    .where(
      and(
        eq(artifactCollections.artifactId, artifactId),
        eq(artifactCollections.name, name),
      ),
    )
    .limit(1);
  return row;
}

async function requireArtifactAccess(
  tx: Pick<Database, "select">,
  scope: ArtifactScope,
  artifactId: string,
  forUpdate = false,
): Promise<void> {
  const base = tx
    .select({ id: workspaceArtifacts.id })
    .from(workspaceArtifacts)
    .where(artifactAccessWhere(scope, artifactId));
  const [artifact] = await (forUpdate ? base.for("update") : base).limit(1);
  if (!artifact) {
    throw new ArtifactNotFoundError();
  }
}

export function createArtifactCollectionsStore(
  database: Database,
): ArtifactCollectionsStore {
  return {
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
        await requireArtifactAccess(tx, scope, artifactId, true);
        const existing = await findCollection(tx, artifactId, name);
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
      await requireArtifactAccess(database, scope, artifactId);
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

      const { rawLimit, order, sortField, cleanFilter } =
        parseListRecordsOptions(options);
      const sortMode = resolveSortMode(sortField, collection.schemaJson);

      const whereClauses = [
        eq(artifactRecords.artifactId, artifactId),
        eq(artifactRecords.collectionName, collectionName),
      ];

      // Closed exact-match JSON containment filter hitting `artifact_records_data_gin_idx`.
      // Cast via `::text::jsonb` so Bun's SQL driver binds a plain text string rather than
      // double-encoding a string into a JSONB string literal.
      if (cleanFilter && Object.keys(cleanFilter).length > 0) {
        whereClauses.push(
          sql`${artifactRecords.dataJsonb} @> (${JSON.stringify(cleanFilter)}::text)::jsonb`,
        );
      }

      const { scalarTextExpr, scalarNumExpr, orderByClauses } =
        buildRecordQueryExpressions(sortField, sortMode, order);

      if (options.cursor) {
        whereClauses.push(
          buildCursorWhereClause(
            options.cursor,
            sortMode,
            order,
            scalarTextExpr,
            scalarNumExpr,
          ),
        );
      }

      const rows = await database
        .select()
        .from(artifactRecords)
        .where(and(...whereClauses))
        .orderBy(...orderByClauses)
        .limit(rawLimit + 1);

      const hasMore = rows.length > rawLimit;
      const pageRows = hasMore ? rows.slice(0, rawLimit) : rows;
      const records = pageRows.map(toRecordRow);
      const last = hasMore ? pageRows[pageRows.length - 1] : undefined;
      const nextCursor = last
        ? encodeNextRecordCursor(last, sortMode, sortField)
        : null;

      return { records, nextCursor };
    },

    async insertRecord(scope, artifactId, collectionName, input) {
      validateSlug(collectionName, "Collection name");
      const cleanData = toPlainJsonObject(
        validatePlainJsonObject(input.data, "data"),
      );
      assertByteCap(JSON.stringify(cleanData), MAX_RECORD_BYTES, "Record data");

      const recordId = parseRecordId(input.id);

      return database.transaction(async (tx) => {
        await requireArtifactAccess(tx, scope, artifactId, true);
        if (!(await findCollection(tx, artifactId, collectionName))) {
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
          const existing = await selectRecord(
            tx,
            artifactId,
            collectionName,
            recordId,
          );
          if (!existing) throw new Error("Failed to insert artifact record.");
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
        await requireArtifactAccess(tx, scope, artifactId);
        const existing = await selectRecord(
          tx,
          artifactId,
          collectionName,
          recordId,
          true,
        );
        if (!existing) throw new ArtifactNotFoundError("Record not found.");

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
              recordKeyWhere(artifactId, collectionName, recordId),
              eq(artifactRecords.revision, input.baseRevision),
            ),
          )
          .returning();

        if (!updated) {
          const latest = await selectRecord(
            tx,
            artifactId,
            collectionName,
            recordId,
          );
          if (!latest) throw new ArtifactNotFoundError("Record not found.");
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
        await requireArtifactAccess(tx, scope, artifactId);

        const deleted = await tx
          .delete(artifactRecords)
          .where(recordKeyWhere(artifactId, collectionName, recordId))
          .returning({ id: artifactRecords.id });
        if (deleted.length === 0) {
          throw new ArtifactNotFoundError("Record not found.");
        }
        return { deleted: true as const, id: recordId };
      });
    },
  };
}
