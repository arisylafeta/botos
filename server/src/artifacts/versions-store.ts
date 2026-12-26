import { randomUUID } from "node:crypto";
import { normalizeArtifactIconName } from "@openbot/shared/artifact-icons";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  type ArtifactKind,
  artifactCollections,
  artifactVersions,
  channelArtifactPins,
  workspaceArtifacts,
} from "../db/schema";
import { createArtifactPinsStore } from "./pins-store";
import {
  type ArtifactCollectionRecord,
  ArtifactForbiddenError,
  ArtifactNotFoundError,
  type ArtifactStore,
  ArtifactValidationError,
  MAX_SOURCE_BYTES,
} from "./types";
import {
  applyExactOnceEdits,
  artifactAccessWhere,
  assertByteCap,
  toCollection,
  toSummary,
  validateKind,
  validateTitle,
  validateVisibility,
  verifyChannelMembership,
} from "./validation";
import {
  lockArtifactForUpdate,
  parseArtifactIcon,
  prepareCreateArtifactInput,
} from "./version-helpers";

export type ArtifactVersionsStore = Pick<
  ArtifactStore,
  | "listArtifacts"
  | "createArtifact"
  | "getArtifact"
  | "getVersionSource"
  | "updateArtifactMetadata"
  | "createVersion"
  | "pinArtifact"
  | "unpinArtifact"
> &
  Required<Pick<ArtifactStore, "getPinnedChannelId">>;

export function createArtifactVersionsStore(
  database: Database,
): ArtifactVersionsStore {
  const pins = createArtifactPinsStore(database);

  return {
    ...pins,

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
      const {
        kind,
        title,
        visibility,
        icon,
        initialState,
        preparedCollections,
      } = prepareCreateArtifactInput(input);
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
        const existing = await lockArtifactForUpdate(tx, scope, artifactId);
        const updates: Partial<typeof workspaceArtifacts.$inferInsert> = {
          updatedAt: new Date(),
        };

        if (input.title !== undefined) {
          updates.title = validateTitle(input.title);
        }
        if (input.icon !== undefined) {
          updates.icon = parseArtifactIcon(
            input.icon,
            "Icon must be a string or null.",
          );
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
        const artifact = await lockArtifactForUpdate(tx, scope, artifactId);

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
  };
}
