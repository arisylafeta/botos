import type { z } from "zod";
import { withUntrustedNotice } from "../untrusted-content";
import {
  type ArtifactToolContextDeps,
  type ArtifactToolOutput,
  type artifactCreateSchema,
  type artifactDbSchema,
  formatArtifactToolError,
} from "./tool-schemas";

export function pickRawField<T>(
  rawArgs: Record<string, unknown> | undefined,
  key: string,
  fallback: T,
): unknown {
  return rawArgs !== undefined && Object.hasOwn(rawArgs, key)
    ? rawArgs[key]
    : fallback;
}

export function pickRawCollections(
  rawArgs: Record<string, unknown> | undefined,
  parsed: NonNullable<z.infer<typeof artifactCreateSchema>["collections"]>,
) {
  const rawCols = Array.isArray(rawArgs?.collections)
    ? rawArgs.collections
    : null;
  return parsed.map((col, idx) => {
    const rawItem = rawCols?.[idx];
    const rawSchema =
      rawItem &&
      typeof rawItem === "object" &&
      !Array.isArray(rawItem) &&
      Object.hasOwn(rawItem, "schema")
        ? (rawItem as Record<string, unknown>).schema
        : col.schema;
    return {
      name: col.name,
      label: col.label,
      ...(rawSchema !== undefined
        ? { schema: rawSchema as Record<string, unknown> }
        : {}),
    };
  });
}

export async function runArtifactDbAction(
  d: z.infer<typeof artifactDbSchema>,
  deps: ArtifactToolContextDeps,
): Promise<ArtifactToolOutput> {
  const { store, events, scope, rawArgs } = deps;
  try {
    switch (d.action) {
      case "define_collection": {
        if (!d.label) {
          return {
            ok: false,
            error: 'label is required for "define_collection".',
          };
        }
        const rawSchema = pickRawField(rawArgs, "schema", d.schema);
        const collection = await store.defineCollection(scope, d.artifactId, {
          name: d.collection,
          label: d.label,
          ...(rawSchema !== undefined
            ? { schema: rawSchema as Record<string, unknown> }
            : {}),
        });
        events?.publish(d.artifactId, {
          type: "artifact.collection_defined",
          artifactId: d.artifactId,
          collection,
        });
        return withUntrustedNotice(
          { ok: true, collection },
          "artifact database",
          ["collection"],
        );
      }

      case "list": {
        const rawFilter = pickRawField(rawArgs, "filter", d.filter);
        const result = await store.listRecords(
          scope,
          d.artifactId,
          d.collection,
          {
            ...(rawFilter !== undefined
              ? { filter: rawFilter as Record<string, unknown> }
              : {}),
            ...(d.sort !== undefined ? { sort: d.sort } : {}),
            ...(d.order !== undefined ? { order: d.order } : {}),
            ...(d.limit !== undefined ? { limit: d.limit } : {}),
            ...(d.cursor !== undefined ? { cursor: d.cursor } : {}),
          },
        );
        return withUntrustedNotice(
          { ok: true, ...result },
          "artifact database",
          ["records"],
        );
      }

      case "insert": {
        const rawData = pickRawField(rawArgs, "data", d.data);
        if (rawData === undefined) {
          return { ok: false, error: 'data is required for "insert".' };
        }
        const record = await store.insertRecord(
          scope,
          d.artifactId,
          d.collection,
          {
            data: rawData as Record<string, unknown>,
            ...(d.recordId !== undefined ? { id: d.recordId } : {}),
          },
        );
        events?.publish(d.artifactId, {
          type: "artifact.record_changed",
          artifactId: d.artifactId,
          collectionName: d.collection,
          record,
        });
        return withUntrustedNotice({ ok: true, record }, "artifact database", [
          "record",
        ]);
      }

      case "update": {
        if (!d.recordId) {
          return { ok: false, error: 'recordId is required for "update".' };
        }
        if (d.baseRevision === undefined) {
          return {
            ok: false,
            error: 'baseRevision is required for "update".',
          };
        }
        const rawData = pickRawField(rawArgs, "data", d.data);
        if (rawData === undefined) {
          return { ok: false, error: 'data is required for "update".' };
        }
        const record = await store.updateRecord(
          scope,
          d.artifactId,
          d.collection,
          d.recordId,
          {
            data: rawData as Record<string, unknown>,
            baseRevision: d.baseRevision,
            merge: Boolean(d.merge),
          },
        );
        events?.publish(d.artifactId, {
          type: "artifact.record_changed",
          artifactId: d.artifactId,
          collectionName: d.collection,
          record,
        });
        return withUntrustedNotice({ ok: true, record }, "artifact database", [
          "record",
        ]);
      }

      case "delete": {
        if (!d.recordId) {
          return { ok: false, error: 'recordId is required for "delete".' };
        }
        const result = await store.deleteRecord(
          scope,
          d.artifactId,
          d.collection,
          d.recordId,
        );
        events?.publish(d.artifactId, {
          type: "artifact.record_deleted",
          artifactId: d.artifactId,
          collectionName: d.collection,
          recordId: d.recordId,
        });
        return { ok: true, ...result };
      }
    }
  } catch (error) {
    return formatArtifactToolError(error);
  }
}
