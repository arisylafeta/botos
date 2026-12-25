import {
  ARTIFACT_ICON_NAMES,
  normalizeArtifactIconName,
} from "@openbot/shared/artifact-icons";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import { withUntrustedNotice } from "../untrusted-content";
import type { ArtifactEventHub } from "./events";
import {
  ArtifactConflictError,
  type ArtifactScope,
  type ArtifactStore,
  MAX_EDITS_PER_VERSION,
  MAX_RECORD_LIST_LIMIT,
} from "./store";

export type ArtifactToolsDeps = {
  store: ArtifactStore;
  events?: ArtifactEventHub;
  scope: ArtifactScope;
  channelId?: string | null;
  botId?: string | null;
};

const artifactCreateSchema = z.object({
  kind: z
    .enum(["widget", "doc", "sheet"])
    .describe('Artifact kind: "widget" (HTML/JS app), "doc", or "sheet".'),
  title: z.string().min(1).max(200).describe("Short display title."),
  icon: z
    .string()
    .max(64)
    .optional()
    .describe(
      `Always pass a fitting flat icon slug matching the artifact's topic (never pass emojis). Pick one of: ${ARTIFACT_ICON_NAMES.join(", ")}. Only falls back to the default flat icon for the artifact kind if omitted.`,
    ),
  visibility: z
    .enum(["private", "workspace"])
    .optional()
    .describe('Visibility scope (default "private").'),
  sourceText: z
    .string()
    .describe("Initial HTML/Markdown/content source (max 512 KiB)."),
  state: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional initial keyed JSON state."),
  collections: z
    .array(
      z.object({
        name: z
          .string()
          .describe("Collection slug matching /^[a-z][a-z0-9_]{0,47}$/."),
        label: z.string().min(1).max(120).describe("Human-readable label."),
        schema: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("Optional JSON schema describing fields."),
      }),
    )
    .optional()
    .describe("Optional initial CRM/structured collections (max 25)."),
  pin: z
    .boolean()
    .optional()
    .describe(
      "Auto-pin to the current channel (defaults to true when in a channel).",
    ),
});

const artifactEditSchema = z.object({
  artifactId: z.string().min(1).describe("Target artifact ID."),
  edits: z
    .array(
      z.object({
        old: z
          .string()
          .min(1)
          .describe("Exact snippet to replace (must match exactly once)."),
        new: z.string().describe("Replacement snippet."),
      }),
    )
    .min(1)
    .max(MAX_EDITS_PER_VERSION)
    .describe("1 to 100 exact-once replacements applied sequentially."),
});

const artifactReadSchema = z.object({
  artifactId: z.string().min(1).describe("Target artifact ID."),
  version: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Optional specific version number (defaults to latest)."),
});

const artifactStateSchema = z.object({
  artifactId: z.string().min(1).describe("Target artifact ID."),
  action: z
    .enum(["get", "patch"])
    .describe('"get" reads current state; "patch" atomically merges keys.'),
  patch: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Required when action is "patch".'),
  batchId: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe("Optional idempotency batchId for state patch deduplication."),
});

const artifactDbSchema = z.object({
  artifactId: z.string().min(1).describe("Target artifact ID."),
  action: z
    .enum(["define_collection", "list", "insert", "update", "delete"])
    .describe("Database operation to perform."),
  collection: z
    .string()
    .min(1)
    .describe("Collection slug matching /^[a-z][a-z0-9_]{0,47}$/."),
  label: z
    .string()
    .min(1)
    .max(120)
    .optional()
    .describe('Required for "define_collection".'),
  schema: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Optional schema object for "define_collection".'),
  filter: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Closed exact-match JSON containment filter for "list".'),
  sort: z
    .string()
    .optional()
    .describe(
      'Allowlisted sort field for "list" ("created_at", "updated_at", or a schema-declared scalar field).',
    ),
  order: z
    .enum(["asc", "desc"])
    .optional()
    .describe('Sort direction for "list" (default "desc").'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_RECORD_LIST_LIMIT)
    .optional()
    .describe('Maximum records to return for "list" (1..200, default 50).'),
  cursor: z.string().optional().describe('Pagination cursor for "list".'),
  recordId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Target record ID for "update", "delete", or optional custom ID for "insert".',
    ),
  data: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('JSON record payload for "insert" or "update".'),
  baseRevision: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('Mandatory optimistic concurrency revision for "update".'),
  merge: z
    .boolean()
    .optional()
    .describe('When true on "update", merges data keys onto existing record.'),
});

const artifactErrorsSchema = z.object({
  artifactId: z.string().min(1).describe("Target artifact ID."),
});

function formatToolError(error: unknown): {
  ok: false;
  error: string;
  current?: unknown;
  untrusted?: string;
} {
  if (error instanceof ArtifactConflictError) {
    return withUntrustedNotice(
      {
        ok: false as const,
        error: error.message,
        current: error.current,
      },
      "artifact database",
      ["current"],
    );
  }
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Creates the 6 workspace artifact Pi tools strictly scoped to `(organizationId, actorUserId)`.
 * Tool names are written as literals so `server/tests/built-in-tool-labels.test.ts` discovers them.
 */
export function createArtifactTools(deps: ArtifactToolsDeps): HeadlessTool[] {
  const { store, events, scope, channelId, botId } = deps;

  return [
    {
      definition: {
        name: "artifact_create",
        description:
          "Create a persistent workspace artifact (interactive HTML widget, doc, or sheet) with optional keyed state and multi-collection CRM tables, automatically pinning it to the current channel. Always pass a fitting `icon` slug. When referencing an artifact in chat, link cleanly with `[Title](/artifacts/<id>)` so it renders as an inline clickable pill that opens the Artifact Pane (never link `/api/artifacts/*` or invent external URLs).",
        parameters: z.toJSONSchema(artifactCreateSchema) as Record<
          string,
          unknown
        >,
      },
      async execute(args) {
        const parsed = artifactCreateSchema.safeParse(args);
        if (!parsed.success) {
          return {
            ok: false,
            error: `Invalid input: ${z.prettifyError(parsed.error)}`,
          };
        }
        try {
          const data = parsed.data;
          const shouldPin = data.pin !== false && Boolean(channelId);
          const artifact = await store.createArtifact(scope, {
            kind: data.kind,
            title: data.title,
            icon: normalizeArtifactIconName(data.icon),
            visibility: data.visibility ?? "private",
            sourceText: data.sourceText,
            ...(data.state !== undefined ? { state: data.state } : {}),
            ...(data.collections !== undefined
              ? { collections: data.collections }
              : {}),
            originChannelId: channelId ?? null,
            originBotId: botId ?? null,
            pinToChannel: shouldPin,
          });
          if (shouldPin && channelId) {
            events?.publish(artifact.id, {
              type: "artifact.pinned",
              artifactId: artifact.id,
              channelId,
              position: 0,
            });
          }
          return {
            ok: true,
            artifact: {
              id: artifact.id,
              kind: artifact.kind,
              title: artifact.title,
              icon: artifact.icon,
              visibility: artifact.visibility,
              version: artifact.version,
              stateRevision: artifact.stateRevision,
              collections: artifact.collections.map((c) => ({
                name: c.name,
                label: c.label,
              })),
              pinned: shouldPin,
            },
          };
        } catch (error) {
          return formatToolError(error);
        }
      },
    },

    {
      definition: {
        name: "artifact_edit",
        description:
          "Apply 1 to 100 exact-once { old, new } diff-patch replacements to an artifact's latest source, publishing version + 1 while preserving state and db collections and clearing runtime errors.",
        parameters: z.toJSONSchema(artifactEditSchema) as Record<
          string,
          unknown
        >,
      },
      async execute(args) {
        const parsed = artifactEditSchema.safeParse(args);
        if (!parsed.success) {
          return {
            ok: false,
            error: `Invalid input: ${z.prettifyError(parsed.error)}`,
          };
        }
        try {
          const updated = await store.createVersion(
            scope,
            parsed.data.artifactId,
            { edits: parsed.data.edits },
          );
          events?.publish(updated.artifactId, {
            type: "artifact.version",
            artifactId: updated.artifactId,
            version: updated.version,
            updatedAt: updated.updatedAt,
          });
          return {
            ok: true,
            artifactId: updated.artifactId,
            kind: updated.kind,
            icon: updated.icon,
            version: updated.version,
            updatedAt: updated.updatedAt,
          };
        } catch (error) {
          return formatToolError(error);
        }
      },
    },

    {
      definition: {
        name: "artifact_read",
        description:
          "Read an artifact's source text (latest or a specific version) along with its metadata and defined collection schemas.",
        parameters: z.toJSONSchema(artifactReadSchema) as Record<
          string,
          unknown
        >,
      },
      async execute(args) {
        const parsed = artifactReadSchema.safeParse(args);
        if (!parsed.success) {
          return {
            ok: false,
            error: `Invalid input: ${z.prettifyError(parsed.error)}`,
          };
        }
        try {
          const artifact = await store.getArtifact(
            scope,
            parsed.data.artifactId,
            parsed.data.version !== undefined
              ? { version: parsed.data.version }
              : {},
          );
          if (!artifact) {
            return { ok: false, error: "Artifact not found." };
          }
          return withUntrustedNotice(
            {
              ok: true,
              artifactId: artifact.id,
              kind: artifact.kind,
              title: artifact.title,
              visibility: artifact.visibility,
              version: artifact.version,
              latestVersion: artifact.latestVersion,
              stateRevision: artifact.stateRevision,
              sourceText: artifact.sourceText,
              collections: artifact.collections,
            },
            "artifact content",
            ["title", "sourceText", "collections"],
          );
        } catch (error) {
          return formatToolError(error);
        }
      },
    },

    {
      definition: {
        name: "artifact_state",
        description:
          "Read or atomically patch an artifact's keyed JSON state (state_jsonb) with revision tracking and optional batchId idempotency.",
        parameters: z.toJSONSchema(artifactStateSchema) as Record<
          string,
          unknown
        >,
      },
      async execute(args) {
        const parsed = artifactStateSchema.safeParse(args);
        if (!parsed.success) {
          return {
            ok: false,
            error: `Invalid input: ${z.prettifyError(parsed.error)}`,
          };
        }
        try {
          if (parsed.data.action === "get") {
            const artifact = await store.getArtifact(
              scope,
              parsed.data.artifactId,
            );
            if (!artifact) {
              return { ok: false, error: "Artifact not found." };
            }
            return withUntrustedNotice(
              {
                ok: true,
                artifactId: artifact.id,
                state: artifact.state,
                revision: artifact.stateRevision,
              },
              "artifact state",
              ["state"],
            );
          }

          if (!parsed.data.patch) {
            return {
              ok: false,
              error: 'patch object is required when action is "patch".',
            };
          }
          // Preserve raw args.patch so prototype keys are never silently stripped by zod before store validation.
          const rawPatch =
            args && typeof args === "object" && !Array.isArray(args)
              ? (args as { patch?: unknown }).patch
              : parsed.data.patch;
          const result = await store.patchState(scope, parsed.data.artifactId, {
            patch: rawPatch as Record<string, unknown>,
            ...(parsed.data.batchId !== undefined
              ? { batchId: parsed.data.batchId }
              : {}),
          });
          if (!result.deduplicated) {
            events?.publish(parsed.data.artifactId, {
              type: "artifact.state",
              artifactId: parsed.data.artifactId,
              revision: result.revision,
              batchId: result.batchId,
              state: result.state,
            });
          }
          return withUntrustedNotice(
            {
              ok: true,
              artifactId: parsed.data.artifactId,
              state: result.state,
              revision: result.revision,
              batchId: result.batchId,
              deduplicated: result.deduplicated,
            },
            "artifact state",
            ["state"],
          );
        } catch (error) {
          return formatToolError(error);
        }
      },
    },

    {
      definition: {
        name: "artifact_db",
        description:
          "Manage an artifact's structured multi-collection database: define_collection, list (closed JSON containment filter & allowlisted sort), insert, update (mandatory baseRevision), or delete records.",
        parameters: z.toJSONSchema(artifactDbSchema) as Record<string, unknown>,
      },
      async execute(args) {
        const parsed = artifactDbSchema.safeParse(args);
        if (!parsed.success) {
          return {
            ok: false,
            error: `Invalid input: ${z.prettifyError(parsed.error)}`,
          };
        }
        const rawObj =
          args && typeof args === "object" && !Array.isArray(args)
            ? (args as Record<string, unknown>)
            : {};
        const d = parsed.data;
        try {
          switch (d.action) {
            case "define_collection": {
              if (!d.label) {
                return {
                  ok: false,
                  error: 'label is required for "define_collection".',
                };
              }
              const collection = await store.defineCollection(
                scope,
                d.artifactId,
                {
                  name: d.collection,
                  label: d.label,
                  ...(rawObj.schema !== undefined
                    ? { schema: rawObj.schema as Record<string, unknown> }
                    : {}),
                },
              );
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
              const result = await store.listRecords(
                scope,
                d.artifactId,
                d.collection,
                {
                  ...(rawObj.filter !== undefined
                    ? { filter: rawObj.filter as Record<string, unknown> }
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
              if (rawObj.data === undefined) {
                return { ok: false, error: 'data is required for "insert".' };
              }
              const record = await store.insertRecord(
                scope,
                d.artifactId,
                d.collection,
                {
                  data: rawObj.data as Record<string, unknown>,
                  ...(d.recordId !== undefined ? { id: d.recordId } : {}),
                },
              );
              events?.publish(d.artifactId, {
                type: "artifact.record_changed",
                artifactId: d.artifactId,
                collectionName: d.collection,
                record,
              });
              return withUntrustedNotice(
                { ok: true, record },
                "artifact database",
                ["record"],
              );
            }

            case "update": {
              if (!d.recordId) {
                return {
                  ok: false,
                  error: 'recordId is required for "update".',
                };
              }
              if (d.baseRevision === undefined) {
                return {
                  ok: false,
                  error: 'baseRevision is required for "update".',
                };
              }
              if (rawObj.data === undefined) {
                return { ok: false, error: 'data is required for "update".' };
              }
              const record = await store.updateRecord(
                scope,
                d.artifactId,
                d.collection,
                d.recordId,
                {
                  data: rawObj.data as Record<string, unknown>,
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
              return withUntrustedNotice(
                { ok: true, record },
                "artifact database",
                ["record"],
              );
            }

            case "delete": {
              if (!d.recordId) {
                return {
                  ok: false,
                  error: 'recordId is required for "delete".',
                };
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
          return formatToolError(error);
        }
      },
    },

    {
      definition: {
        name: "artifact_errors",
        description:
          "Read deduplicated runtime/CSP errors captured from an artifact's sandboxed iframe so you can diagnose and fix bugs with artifact_edit.",
        parameters: z.toJSONSchema(artifactErrorsSchema) as Record<
          string,
          unknown
        >,
      },
      async execute(args) {
        const parsed = artifactErrorsSchema.safeParse(args);
        if (!parsed.success) {
          return {
            ok: false,
            error: `Invalid input: ${z.prettifyError(parsed.error)}`,
          };
        }
        try {
          const result = await store.getErrors(scope, parsed.data.artifactId);
          return withUntrustedNotice(
            {
              ok: true,
              artifactId: result.artifactId,
              latestVersion: result.latestVersion,
              errors: result.errors,
            },
            "artifact runtime error",
            ["errors"],
          );
        } catch (error) {
          return formatToolError(error);
        }
      },
    },
  ];
}
