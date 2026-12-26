import { attachmentUrl, MAX_IMAGE_BYTES } from "@openbot/shared/attachments";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  attachments,
  channelMemberships,
  channels,
  groupBotThreads,
  intelligenceChannelMappings,
} from "../db/schema";
import { sniffMimeType } from "./attachment-mime";
import { inTheTurnsChannel, isUuidShaped } from "./attachment-turn";

/** Maximum number of attachments one `message_bot` handoff may carry. */
export const MAX_HANDOFF_ATTACHMENTS = 5;

export type ClonedAttachment = {
  id: string;
  sourceId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
};

export type GeneratedAttachment = {
  id: string;
  url: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
};

const GENERATED_IMAGE_MIME_ALLOWLIST = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(0)}MB`;
}

function sanitizeGeneratedFilename(raw: string, mimeType: string): string {
  const ext =
    mimeType === "image/jpeg"
      ? ".jpg"
      : mimeType === "image/webp"
        ? ".webp"
        : ".png";
  const base = Array.from(raw.replace(/[/\\]/g, "_"))
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("")
    .trim()
    .slice(0, 120);
  if (!base) return `generated-image${ext}`;
  const withoutExt = base.replace(/\.[a-z0-9]+$/i, "");
  return `${withoutExt || "generated-image"}${ext}`;
}

export async function validateAttachmentsForHandoff(
  database: Database,
  scope: { actorId: string; threadId?: string; channelId?: string },
  ids: readonly string[],
): Promise<{ ok: true; ids: string[] } | { ok: false; refusal: string }> {
  const uniqueIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return { ok: true, ids: [] };
  if (uniqueIds.length > MAX_HANDOFF_ATTACHMENTS) {
    return {
      ok: false,
      refusal: `Nothing was sent: you can share at most ${MAX_HANDOFF_ATTACHMENTS} attachments in one handoff.`,
    };
  }
  const malformed = uniqueIds.filter((id) => !isUuidShaped(id));
  if (malformed.length > 0) {
    return {
      ok: false,
      refusal: `Nothing was sent: invalid attachment id (${malformed.map((id) => `"${id}"`).join(", ")}).`,
    };
  }

  const channelScope = scope.channelId
    ? eq(attachments.channelId, scope.channelId)
    : scope.threadId
      ? inTheTurnsChannel(database, scope.threadId)
      : undefined;

  const found = await database
    .select({ id: attachments.id })
    .from(attachments)
    .innerJoin(
      channels,
      and(eq(channels.id, attachments.channelId), isNull(channels.deletedAt)),
    )
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, attachments.channelId),
        eq(channelMemberships.userId, scope.actorId),
      ),
    )
    .where(
      and(
        inArray(attachments.id, uniqueIds),
        ...(channelScope ? [channelScope] : []),
        isNotNull(attachments.attachedAt),
      ),
    );

  const validSet = new Set(found.map((row) => row.id));
  const missing = uniqueIds.filter((id) => !validSet.has(id));
  if (missing.length > 0) {
    return {
      ok: false,
      refusal: `Nothing was sent: ${missing.length === 1 ? "an attachment isn't" : "attachments aren't"} available to share from this conversation (${missing.map((id) => `"${id}"`).join(", ")}).`,
    };
  }
  return { ok: true, ids: uniqueIds };
}

export async function cloneAttachmentsToChannel(
  database: Database,
  scope: {
    actorId: string;
    sourceThreadId?: string;
    sourceChannelId?: string;
    targetChannelId: string;
  },
  ids: readonly string[],
): Promise<ClonedAttachment[]> {
  const uniqueIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return [];
  if (uniqueIds.length > MAX_HANDOFF_ATTACHMENTS) {
    throw new Error(
      `Cannot hand off more than ${MAX_HANDOFF_ATTACHMENTS} attachments.`,
    );
  }
  const malformed = uniqueIds.filter((id) => !isUuidShaped(id));
  if (malformed.length > 0) {
    throw new Error(
      `Invalid attachment id(s) for handoff: ${malformed.join(", ")}.`,
    );
  }

  return await database.transaction(async (transaction) => {
    const [targetMembership] = await transaction
      .select({ channelId: channelMemberships.channelId })
      .from(channelMemberships)
      .innerJoin(
        channels,
        and(
          eq(channels.id, channelMemberships.channelId),
          isNull(channels.deletedAt),
        ),
      )
      .where(
        and(
          eq(channelMemberships.channelId, scope.targetChannelId),
          eq(channelMemberships.userId, scope.actorId),
        ),
      )
      .limit(1);
    if (!targetMembership) {
      throw new Error(
        `Actor ${scope.actorId} is not a member of live target channel ${scope.targetChannelId}.`,
      );
    }

    const channelScope = scope.sourceChannelId
      ? eq(attachments.channelId, scope.sourceChannelId)
      : scope.sourceThreadId
        ? inTheTurnsChannel(
            transaction as unknown as Database,
            scope.sourceThreadId,
          )
        : undefined;

    const sourceRows = await transaction
      .select({
        id: attachments.id,
        name: attachments.name,
        mimeType: attachments.mimeType,
        sizeBytes: attachments.sizeBytes,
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
          eq(channelMemberships.userId, scope.actorId),
        ),
      )
      .where(
        and(
          inArray(attachments.id, uniqueIds),
          ...(channelScope ? [channelScope] : []),
          isNotNull(attachments.attachedAt),
        ),
      );

    const byId = new Map(sourceRows.map((row) => [row.id, row]));
    const missing = uniqueIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new Error(
        `Attachment(s) not available to copy on handoff: ${missing.join(", ")}.`,
      );
    }

    const now = new Date();
    const cloned: ClonedAttachment[] = [];
    for (const sourceId of uniqueIds) {
      const source = byId.get(sourceId);
      if (!source) continue;
      const [inserted] = await transaction
        .insert(attachments)
        .values({
          channelId: scope.targetChannelId,
          uploadedBy: scope.actorId,
          name: source.name,
          mimeType: source.mimeType,
          sizeBytes: source.sizeBytes,
          bytes: source.bytes,
          attachedAt: now,
        })
        .returning({
          id: attachments.id,
          name: attachments.name,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
        });
      if (!inserted) {
        throw new Error(`Failed to clone attachment ${sourceId}.`);
      }
      cloned.push({
        id: inserted.id,
        sourceId,
        name: inserted.name,
        mimeType: inserted.mimeType,
        sizeBytes: inserted.sizeBytes,
        url: attachmentUrl(inserted.id),
      });
    }
    return cloned;
  });
}

export async function saveGeneratedAttachment(
  database: Database,
  input: {
    actorId: string;
    threadId: string;
    channelId?: string;
    filename: string;
    bytes: Uint8Array;
  },
): Promise<GeneratedAttachment> {
  if (input.bytes.byteLength === 0) {
    throw new Error("Generated image is empty.");
  }
  if (input.bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new Error(
      `Generated image exceeds the ${megabytes(MAX_IMAGE_BYTES)} image limit.`,
    );
  }

  const mimeType = sniffMimeType(input.bytes, "");
  if (!GENERATED_IMAGE_MIME_ALLOWLIST.has(mimeType)) {
    throw new Error(
      `Unsupported generated image type (${mimeType}). Only PNG, JPEG, and WebP are allowed.`,
    );
  }

  const safeName = sanitizeGeneratedFilename(input.filename, mimeType);
  let targetChannelId: string | null = null;

  if (input.channelId) {
    const [verified] = await database
      .select({ channelId: channels.id })
      .from(channels)
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, input.actorId),
        ),
      )
      .where(and(eq(channels.id, input.channelId), isNull(channels.deletedAt)))
      .limit(1);
    targetChannelId = verified?.channelId ?? null;
  } else {
    const [direct] = await database
      .select({ channelId: intelligenceChannelMappings.channelId })
      .from(intelligenceChannelMappings)
      .innerJoin(
        channels,
        and(
          eq(channels.id, intelligenceChannelMappings.channelId),
          isNull(channels.deletedAt),
        ),
      )
      .innerJoin(
        channelMemberships,
        and(
          eq(
            channelMemberships.channelId,
            intelligenceChannelMappings.channelId,
          ),
          eq(channelMemberships.userId, input.actorId),
        ),
      )
      .where(eq(intelligenceChannelMappings.threadId, input.threadId))
      .limit(1);

    if (direct) {
      targetChannelId = direct.channelId;
    } else {
      const [group] = await database
        .select({ channelId: groupBotThreads.channelId })
        .from(groupBotThreads)
        .innerJoin(
          channels,
          and(
            eq(channels.id, groupBotThreads.channelId),
            isNull(channels.deletedAt),
          ),
        )
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, groupBotThreads.channelId),
            eq(channelMemberships.userId, input.actorId),
          ),
        )
        .where(eq(groupBotThreads.threadId, input.threadId))
        .limit(1);
      targetChannelId = group?.channelId ?? null;
    }
  }

  if (!targetChannelId) {
    throw new Error(
      "Cannot save generated image: actor is not a member of a live channel for this conversation.",
    );
  }

  const [inserted] = await database
    .insert(attachments)
    .values({
      channelId: targetChannelId,
      uploadedBy: input.actorId,
      name: safeName,
      mimeType,
      sizeBytes: input.bytes.byteLength,
      bytes: Buffer.from(input.bytes),
      attachedAt: new Date(),
    })
    .returning({
      id: attachments.id,
      name: attachments.name,
      mimeType: attachments.mimeType,
      sizeBytes: attachments.sizeBytes,
    });

  if (!inserted) {
    throw new Error("Failed to persist generated image attachment.");
  }

  return {
    id: inserted.id,
    url: attachmentUrl(inserted.id),
    name: inserted.name,
    mimeType: inserted.mimeType,
    sizeBytes: inserted.sizeBytes,
  };
}
