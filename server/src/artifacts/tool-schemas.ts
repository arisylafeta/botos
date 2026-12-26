import { ARTIFACT_ICON_NAMES } from "@openbot/shared/artifact-icons";
import { z } from "zod";
import { withUntrustedNotice } from "../untrusted-content";
import type { ArtifactEventHub } from "./events";
import {
  ArtifactConflictError,
  type ArtifactScope,
  type ArtifactStore,
  MAX_EDITS_PER_VERSION,
  MAX_RECORD_LIST_LIMIT,
} from "./types";
import { validatePlainJsonObject } from "./validation";

export type ArtifactToolsDeps = {
  store: ArtifactStore;
  events?: ArtifactEventHub;
  scope: ArtifactScope;
  channelId?: string | null;
  botId?: string | null;
};

export type ArtifactToolContextDeps = ArtifactToolsDeps & {
  /** Raw pre-Zod argument object preserving prototype-polluting keys for store validation. */
  readonly rawArgs?: Record<string, unknown>;
};

export type ArtifactToolErrorResult = {
  ok: false;
  error: string;
  current?: unknown;
  untrusted?: string;
};

export type ArtifactToolOutput = Record<string, unknown>;

const artifactIdField = () => z.string().min(1).describe("Target artifact ID.");
const jsonRecordField = () =>
  z
    .unknown()
    .superRefine((raw, ctx) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      try {
        validatePlainJsonObject(raw, "object");
      } catch (error) {
        ctx.addIssue({
          code: "custom",
          message:
            error instanceof Error ? error.message : "Invalid JSON object.",
        });
      }
    })
    .pipe(z.record(z.string(), z.unknown()));

export const artifactCreateSchema = z.strictObject({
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
  state: jsonRecordField()
    .optional()
    .describe("Optional initial keyed JSON state."),
  collections: z
    .array(
      z.strictObject({
        name: z
          .string()
          .describe("Collection slug matching /^[a-z][a-z0-9_]{0,47}$/."),
        label: z.string().min(1).max(120).describe("Human-readable label."),
        schema: jsonRecordField()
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

export const artifactEditSchema = z.strictObject({
  artifactId: artifactIdField(),
  edits: z
    .array(
      z.strictObject({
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

export const artifactReadSchema = z.strictObject({
  artifactId: artifactIdField(),
  version: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Optional specific version number (defaults to latest)."),
});

export const artifactStateSchema = z.strictObject({
  artifactId: artifactIdField(),
  action: z
    .enum(["get", "patch"])
    .describe('"get" reads current state; "patch" atomically merges keys.'),
  patch: jsonRecordField()
    .optional()
    .describe('Required when action is "patch".'),
  batchId: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .describe("Optional idempotency batchId for state patch deduplication."),
});

export const artifactDbSchema = z.strictObject({
  artifactId: artifactIdField(),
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
  schema: jsonRecordField()
    .optional()
    .describe('Optional schema object for "define_collection".'),
  filter: jsonRecordField()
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
  data: jsonRecordField()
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

export const artifactErrorsSchema = z.strictObject({
  artifactId: artifactIdField(),
});

export function formatArtifactToolError(
  error: unknown,
): ArtifactToolErrorResult {
  if (error instanceof ArtifactConflictError) {
    return withUntrustedNotice(
      { ok: false as const, error: error.message, current: error.current },
      "artifact database",
      ["current"],
    );
  }
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  };
}
