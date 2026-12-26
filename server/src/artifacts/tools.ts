import { normalizeArtifactIconName } from "@openbot/shared/artifact-icons";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import {
  brandOrgScope,
  type CompiledToolSpec,
  defineTool,
  type SafeFetchFn,
  type ToolInput,
  type ToolResult,
} from "@openbot/toolkit/tool";
import { z } from "zod";
import { withUntrustedNotice } from "../untrusted-content";
import {
  pickRawCollections,
  pickRawField,
  runArtifactDbAction,
} from "./tool-db";
import {
  type ArtifactToolContextDeps,
  type ArtifactToolOutput,
  type ArtifactToolsDeps,
  artifactCreateSchema,
  artifactDbSchema,
  artifactEditSchema,
  artifactErrorsSchema,
  artifactReadSchema,
  artifactStateSchema,
  formatArtifactToolError,
} from "./tool-schemas";

export * from "./tool-schemas";

const blockedArtifactFetch: SafeFetchFn = async () => {
  throw new Error("Artifact tools do not permit outbound network requests.");
};

const toResult = (
  payload: ArtifactToolOutput,
): ToolResult<ArtifactToolOutput> => ({
  content: JSON.stringify(payload),
  details: payload,
});

async function runTool(
  work: () => Promise<ArtifactToolOutput>,
): Promise<ToolResult<ArtifactToolOutput>> {
  try {
    return toResult(await work());
  } catch (error) {
    return toResult(formatArtifactToolError(error));
  }
}

export const artifactCreateTool = defineTool<
  typeof artifactCreateSchema,
  ArtifactToolContextDeps,
  ArtifactToolOutput
>({
  name: "artifact_create",
  label: "Create Artifact",
  toolset: "artifacts",
  description:
    "Create a persistent workspace artifact (interactive HTML widget, doc, or sheet) with optional keyed state and multi-collection CRM tables, automatically pinning it to the current channel. Always pass a fitting `icon` slug. When referencing an artifact in chat, link cleanly with `[Title](/artifacts/<id>)` so it renders as an inline clickable pill that opens the Artifact Pane (never link `/api/artifacts/*` or invent external URLs).",
  promptSnippet: "Create a persistent workspace artifact.",
  deferred: true,
  access: "write",
  actionKind: "publishing",
  input: artifactCreateSchema,
  execute: (data, ctx) =>
    runTool(async () => {
      const { store, events, scope, channelId, botId, rawArgs } = ctx.deps;
      const shouldPin = data.pin !== false && Boolean(channelId);
      const rawState = pickRawField(rawArgs, "state", data.state);
      const artifact = await store.createArtifact(scope, {
        kind: data.kind,
        title: data.title,
        icon: normalizeArtifactIconName(data.icon),
        visibility: data.visibility ?? "private",
        sourceText: data.sourceText,
        ...(rawState !== undefined
          ? { state: rawState as Record<string, unknown> }
          : {}),
        ...(data.collections !== undefined
          ? { collections: pickRawCollections(rawArgs, data.collections) }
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
    }),
});

export const artifactEditTool = defineTool<
  typeof artifactEditSchema,
  ArtifactToolContextDeps,
  ArtifactToolOutput
>({
  name: "artifact_edit",
  label: "Edit Artifact",
  toolset: "artifacts",
  description:
    "Apply 1 to 100 exact-once { old, new } diff-patch replacements to an artifact's latest source, publishing version + 1 while preserving state and db collections and clearing runtime errors.",
  promptSnippet: "Apply exact-once source edits to an artifact.",
  deferred: true,
  access: "write",
  actionKind: "publishing",
  input: artifactEditSchema,
  execute: (data, ctx) =>
    runTool(async () => {
      const { store, events, scope } = ctx.deps;
      const updated = await store.createVersion(scope, data.artifactId, {
        edits: data.edits,
      });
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
    }),
});

export const artifactReadTool = defineTool<
  typeof artifactReadSchema,
  ArtifactToolContextDeps,
  ArtifactToolOutput
>({
  name: "artifact_read",
  label: "Read Artifact",
  toolset: "artifacts",
  description:
    "Read an artifact's source text (latest or a specific version) along with its metadata and defined collection schemas.",
  promptSnippet: "Read an artifact's source, metadata, and collections.",
  deferred: true,
  access: "read",
  input: artifactReadSchema,
  execute: (data, ctx) =>
    runTool(async () => {
      const artifact = await ctx.deps.store.getArtifact(
        ctx.deps.scope,
        data.artifactId,
        data.version !== undefined ? { version: data.version } : {},
      );
      if (!artifact) return { ok: false, error: "Artifact not found." };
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
    }),
});

export const artifactStateTool = defineTool<
  typeof artifactStateSchema,
  ArtifactToolContextDeps,
  ArtifactToolOutput
>({
  name: "artifact_state",
  label: "Artifact State",
  toolset: "artifacts",
  description:
    "Read or atomically patch an artifact's keyed JSON state (state_jsonb) with revision tracking and optional batchId idempotency.",
  promptSnippet: "Read or patch an artifact's keyed JSON state.",
  deferred: true,
  access: "write",
  actionKind: "publishing",
  input: artifactStateSchema,
  execute: (data, ctx) =>
    runTool(async () => {
      const { store, events, scope, rawArgs } = ctx.deps;
      if (data.action === "get") {
        const artifact = await store.getArtifact(scope, data.artifactId);
        if (!artifact) return { ok: false, error: "Artifact not found." };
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
      if (!data.patch) {
        return {
          ok: false,
          error: 'patch object is required when action is "patch".',
        };
      }
      // Preserve raw patch so prototype keys are never silently stripped by zod before store validation.
      const rawPatch = pickRawField(rawArgs, "patch", data.patch);
      const result = await store.patchState(scope, data.artifactId, {
        patch: rawPatch as Record<string, unknown>,
        ...(data.batchId !== undefined ? { batchId: data.batchId } : {}),
      });
      if (!result.deduplicated) {
        events?.publish(data.artifactId, {
          type: "artifact.state",
          artifactId: data.artifactId,
          revision: result.revision,
          batchId: result.batchId,
          state: result.state,
        });
      }
      return withUntrustedNotice(
        {
          ok: true,
          artifactId: data.artifactId,
          state: result.state,
          revision: result.revision,
          batchId: result.batchId,
          deduplicated: result.deduplicated,
        },
        "artifact state",
        ["state"],
      );
    }),
});

export const artifactDbTool = defineTool<
  typeof artifactDbSchema,
  ArtifactToolContextDeps,
  ArtifactToolOutput
>({
  name: "artifact_db",
  label: "Artifact Database",
  toolset: "artifacts",
  description:
    "Manage an artifact's structured multi-collection database: define_collection, list (closed JSON containment filter & allowlisted sort), insert, update (mandatory baseRevision), or delete records.",
  promptSnippet: "Query or mutate an artifact's structured database.",
  deferred: true,
  access: "destructive",
  actionKind: "deleting",
  input: artifactDbSchema,
  execute: async (data, ctx) =>
    toResult(await runArtifactDbAction(data, ctx.deps)),
});

export const artifactErrorsTool = defineTool<
  typeof artifactErrorsSchema,
  ArtifactToolContextDeps,
  ArtifactToolOutput
>({
  name: "artifact_errors",
  label: "Artifact Errors",
  toolset: "artifacts",
  description:
    "Read deduplicated runtime/CSP errors captured from an artifact's sandboxed iframe so you can diagnose and fix bugs with artifact_edit.",
  promptSnippet: "Read runtime/CSP errors captured from an artifact.",
  deferred: true,
  access: "read",
  input: artifactErrorsSchema,
  execute: (data, ctx) =>
    runTool(async () => {
      const result = await ctx.deps.store.getErrors(
        ctx.deps.scope,
        data.artifactId,
      );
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
    }),
});

export const ARTIFACT_TOOL_SPECS = [
  artifactCreateTool,
  artifactEditTool,
  artifactReadTool,
  artifactStateTool,
  artifactDbTool,
  artifactErrorsTool,
] as const;

function adaptArtifactTool<I extends ToolInput>(
  spec: Readonly<
    CompiledToolSpec<I, ArtifactToolContextDeps, ArtifactToolOutput>
  >,
  deps: ArtifactToolsDeps,
): HeadlessTool {
  const definition = Object.assign(
    { name: spec.name },
    {
      description: spec.description,
      parameters: z.toJSONSchema(spec.input) as Record<string, unknown>,
    },
  );
  const verifiedScope = brandOrgScope({
    orgId: deps.scope.organizationId.trim() || "default",
    actorId: deps.scope.actorUserId.trim() || "anonymous",
    role: "user",
  });
  return {
    definition,
    async execute(args, execCtx) {
      const parsed = spec.input.safeParse(args);
      if (!parsed.success) {
        return {
          ok: false,
          error: `Invalid input: ${z.prettifyError(parsed.error)}`,
        };
      }
      const rawArgs =
        args && typeof args === "object" && !Array.isArray(args)
          ? (args as Record<string, unknown>)
          : undefined;
      const result = await spec.execute(parsed.data, {
        scope: verifiedScope,
        signal: execCtx.signal,
        deps: { ...deps, rawArgs },
        safeFetch: blockedArtifactFetch,
      });
      return result.details;
    },
  };
}

export function createArtifactTools(deps: ArtifactToolsDeps): HeadlessTool[] {
  return [
    adaptArtifactTool(artifactCreateTool, deps),
    adaptArtifactTool(artifactEditTool, deps),
    adaptArtifactTool(artifactReadTool, deps),
    adaptArtifactTool(artifactStateTool, deps),
    adaptArtifactTool(artifactDbTool, deps),
    adaptArtifactTool(artifactErrorsTool, deps),
  ];
}
