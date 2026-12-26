import { eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { type ArtifactRuntimeError, workspaceArtifacts } from "../db/schema";
import {
  ArtifactNotFoundError,
  type ArtifactStore,
  ArtifactValidationError,
  MAX_BATCH_IDS,
  MAX_ERROR_MESSAGE_CHARS,
  MAX_ERROR_SOURCE_CHARS,
  MAX_ERRORS_PER_ARTIFACT,
  MAX_STATE_BYTES,
} from "./types";
import {
  artifactAccessWhere,
  assertByteCap,
  mergeStateSafe,
  validatePlainJsonObject,
} from "./validation";

export type ArtifactStateStore = Pick<
  ArtifactStore,
  "patchState" | "appendError" | "getErrors"
>;

export function createArtifactStateStore(
  database: Database,
): ArtifactStateStore {
  return {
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
  };
}
