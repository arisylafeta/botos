import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client";
import {
  attachments,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
} from "../db/schema";
import type { StoredAttachment } from "./attachment-parts";

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidShaped(value: string): boolean {
  return UUID_SHAPE.test(value);
}

/**
 * Restricts attachments to the channel mapped to `threadId` when mapped;
 * degrades to membership-only scoping for unmapped scratch/direct threads.
 */
export function inTheTurnsChannel(database: Database, threadId: string) {
  const channelOfThisThread = () =>
    database
      .select({ channelId: intelligenceChannelMappings.channelId })
      .from(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.threadId, threadId));
  return or(
    inArray(attachments.channelId, channelOfThisThread()),
    notExists(channelOfThisThread()),
  );
}

/** Pure actor-scoped read of a channel attachment for a model turn. */
export async function loadAttachmentForTurn(
  database: Database,
  turn: { actorId: string; threadId: string },
  id: string,
): Promise<StoredAttachment | null> {
  if (!isUuidShaped(id)) return null;

  const [row] = await database
    .select({
      mimeType: attachments.mimeType,
      name: attachments.name,
      bytes: attachments.bytes,
    })
    .from(attachments)
    .innerJoin(
      channels,
      and(eq(channels.id, attachments.channelId), isNull(channels.deletedAt)),
    )
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, attachments.channelId),
        eq(channelMemberships.userId, turn.actorId),
      ),
    )
    .where(
      and(
        eq(attachments.id, id),
        inTheTurnsChannel(database, turn.threadId),
        or(
          isNotNull(attachments.attachedAt),
          eq(attachments.uploadedBy, turn.actorId),
        ),
      ),
    );
  return row ?? null;
}

class UnrecordedSend extends Error {
  constructor(readonly unrecorded: readonly string[]) {
    super(`Attachments were not recorded as sent: ${unrecorded.join(", ")}.`);
    this.name = "UnrecordedSend";
  }
}

/** Transactionally stamps `attachedAt` for the uploader's sent attachments in a turn's channel. */
export async function markAttachmentsSent(
  database: Database,
  turn: { actorId: string; threadId: string },
  ids: readonly string[],
): Promise<void> {
  const known = ids.filter(isUuidShaped);
  if (known.length === 0) return;

  const unrecorded = await database
    .transaction(async (transaction) => {
      await transaction
        .update(attachments)
        .set({ attachedAt: new Date() })
        .where(
          and(
            inArray(attachments.id, known),
            eq(attachments.uploadedBy, turn.actorId),
            inTheTurnsChannel(database, turn.threadId),
            isNull(attachments.attachedAt),
          ),
        );

      const recorded = await transaction
        .select({ id: attachments.id })
        .from(attachments)
        .where(
          and(
            inArray(attachments.id, known),
            inTheTurnsChannel(database, turn.threadId),
            isNotNull(attachments.attachedAt),
          ),
        );

      const durable = new Set(recorded.map((row) => row.id));
      const missing = known.filter((id) => !durable.has(id));
      if (missing.length > 0) throw new UnrecordedSend(missing);
      return [];
    })
    .catch((error: unknown) => {
      const missing: readonly string[] =
        error instanceof UnrecordedSend ? error.unrecorded : known;
      console.error(
        `Could not record attachments as sent for ${turn.actorId} in ${turn.threadId}: ${missing.join(", ")}.`,
        error,
      );
      return missing;
    });

  if (unrecorded.length === 0) return;

  const named = unrecorded.map((id) => `"${id}"`).join(", ");
  throw new Error(
    `Your message wasn't sent because ${unrecorded.length === 1 ? "an attachment on it" : "attachments on it"} couldn't be saved (${named}). ` +
      "Attach the files again and resend.",
  );
}

/** Transactionally stamps `attachedAt` inside an explicit live channel (e.g. group conversations). */
export async function markChannelAttachmentsSent(
  database: Database,
  scope: { actorId: string; channelId: string },
  ids: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return;
  const invalid = uniqueIds.filter((id) => !isUuidShaped(id));
  if (invalid.length > 0) {
    const named = invalid.map((id) => `"${id}"`).join(", ");
    throw new Error(
      `Your message wasn't sent because ${invalid.length === 1 ? "an attachment id was invalid" : "attachment ids were invalid"} (${named}).`,
    );
  }

  const memberOfLiveChannel = () =>
    exists(
      database
        .select({ member: sql`1` })
        .from(channelMemberships)
        .innerJoin(channels, eq(channels.id, channelMemberships.channelId))
        .where(
          and(
            eq(channelMemberships.channelId, scope.channelId),
            eq(channelMemberships.userId, scope.actorId),
            isNull(channels.deletedAt),
          ),
        ),
    );

  const unrecorded = await database
    .transaction(async (transaction) => {
      await transaction
        .update(attachments)
        .set({ attachedAt: new Date() })
        .where(
          and(
            inArray(attachments.id, uniqueIds),
            eq(attachments.channelId, scope.channelId),
            eq(attachments.uploadedBy, scope.actorId),
            memberOfLiveChannel(),
            isNull(attachments.attachedAt),
          ),
        );

      const recorded = await transaction
        .select({ id: attachments.id })
        .from(attachments)
        .where(
          and(
            inArray(attachments.id, uniqueIds),
            eq(attachments.channelId, scope.channelId),
            memberOfLiveChannel(),
            isNotNull(attachments.attachedAt),
          ),
        );

      const durable = new Set(recorded.map((row) => row.id));
      const missing = uniqueIds.filter((id) => !durable.has(id));
      if (missing.length > 0) throw new UnrecordedSend(missing);
      return [];
    })
    .catch((error: unknown) => {
      const missing: readonly string[] =
        error instanceof UnrecordedSend ? error.unrecorded : uniqueIds;
      console.error(
        `Could not record channel attachments as sent for ${scope.actorId} in ${scope.channelId}: ${missing.join(", ")}.`,
        error,
      );
      return missing;
    });

  if (unrecorded.length === 0) return;

  const named = unrecorded.map((id) => `"${id}"`).join(", ");
  throw new Error(
    `Your message wasn't sent because ${unrecorded.length === 1 ? "an attachment on it" : "attachments on it"} couldn't be saved (${named}). ` +
      "Attach the files again and resend.",
  );
}
