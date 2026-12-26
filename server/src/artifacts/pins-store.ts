import { and, desc, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  channelArtifactPins,
  channelMemberships,
  workspaceArtifacts,
} from "../db/schema";
import {
  ArtifactNotFoundError,
  type ArtifactScope,
  type ArtifactStore,
  ArtifactValidationError,
} from "./types";
import { artifactAccessWhere, verifyChannelMembership } from "./validation";

export type ArtifactPinsStore = Required<
  Pick<ArtifactStore, "getPinnedChannelId">
> &
  Pick<ArtifactStore, "pinArtifact" | "unpinArtifact">;

async function assertArtifactAndChannel(
  tx: Pick<Database, "select">,
  scope: ArtifactScope,
  artifactId: string,
  channelId: string,
): Promise<void> {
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
}

export function createArtifactPinsStore(database: Database): ArtifactPinsStore {
  return {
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

    async pinArtifact(scope, artifactId, channelId, position = 0) {
      if (typeof channelId !== "string" || !channelId.trim()) {
        throw new ArtifactValidationError("channelId is required.");
      }
      const pos = Number.isInteger(position) ? position : 0;

      return database.transaction(async (tx) => {
        await assertArtifactAndChannel(tx, scope, artifactId, channelId);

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
        await assertArtifactAndChannel(tx, scope, artifactId, channelId);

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
  };
}
