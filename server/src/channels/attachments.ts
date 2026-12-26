import { classifyAttachment } from "@openbot/shared/attachments";
import { and, eq, exists, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { attachments, channelMemberships, channels } from "../db/schema";
import { isUuidShaped } from "./attachment-turn";

export {
  type ClonedAttachment,
  cloneAttachmentsToChannel,
  type GeneratedAttachment,
  MAX_HANDOFF_ATTACHMENTS,
  saveGeneratedAttachment,
  validateAttachmentsForHandoff,
} from "./attachment-handoff";
export {
  loadAttachmentForTurn,
  markAttachmentsSent,
  markChannelAttachmentsSent,
} from "./attachment-turn";
export {
  createChannelAttachmentRoutes,
  MAX_STAGED_ATTACHMENTS_PER_UPLOADER,
} from "./attachment-upload-routes";

const ATTACHMENT_CACHE_CONTROL = "private, no-cache";

function withoutControlCharacters(name: string): string {
  return Array.from(name)
    .map((char) => {
      const codePoint = char.codePointAt(0) ?? 0;
      return codePoint < 0x20 || codePoint === 0x7f ? "_" : char;
    })
    .join("");
}

function escapeFilename(name: string): string {
  return withoutControlCharacters(name)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

function foldToLatin1(name: string): string {
  return Array.from(name)
    .map((char) => {
      const codePoint = char.codePointAt(0) ?? 0;
      return codePoint > 0xff ? "_" : char;
    })
    .join("");
}

function encodeRfc5987ValueChars(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function contentDispositionFilename(name: string): string {
  const safe = withoutControlCharacters(name);
  const quoted = foldToLatin1(escapeFilename(safe));
  const extended = encodeRfc5987ValueChars(safe);
  return `filename="${quoted}"; filename*=UTF-8''${extended}`;
}

function ifNoneMatchHolds(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((candidate) => candidate.trim())
    .some(
      (candidate) =>
        candidate === "*" || candidate.replace(/^W\//, "") === etag,
    );
}

function attachmentHeaders(
  row: { name: string; mimeType: string },
  etag: string,
): Record<string, string> {
  const kind = classifyAttachment(row.mimeType);
  return {
    "Content-Type": row.mimeType,
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition":
      kind === "image"
        ? "inline"
        : `attachment; ${contentDispositionFilename(row.name)}`,
    "Cache-Control": ATTACHMENT_CACHE_CONTROL,
    ETag: etag,
  };
}

type AttachmentContext = Context<{ Variables: AppVariables }>;

function noSuchAttachment(context: AttachmentContext) {
  return context.json({ error: "No such attachment." }, 404);
}

function couldNotReadAttachment(context: AttachmentContext) {
  return context.json(
    { error: "Couldn't open that attachment. Try again." },
    503,
  );
}

function visibleToActor(database: Database, actorId: string, id: string) {
  return and(
    eq(attachments.id, id),
    exists(
      database
        .select({ member: sql`1` })
        .from(channelMemberships)
        .innerJoin(channels, eq(channels.id, channelMemberships.channelId))
        .where(
          and(
            eq(channelMemberships.channelId, attachments.channelId),
            eq(channelMemberships.userId, actorId),
            isNull(channels.deletedAt),
          ),
        ),
    ),
    or(isNotNull(attachments.attachedAt), eq(attachments.uploadedBy, actorId)),
  );
}

async function readOrNull<TRows>(
  query: PromiseLike<TRows>,
  actorId: string,
  id: string,
): Promise<TRows | null> {
  try {
    return await query;
  } catch (error) {
    console.error(`Could not read attachment ${id} for ${actorId}.`, error);
    return null;
  }
}

export function createAttachmentRoutes(
  database: Database,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.get("/:id", requireUser, async (context) => {
    const actor = context.var.actor;
    const id = context.req.param("id");
    if (!isUuidShaped(id)) return noSuchAttachment(context);

    const etag = `"${id}"`;
    if (ifNoneMatchHolds(context.req.header("If-None-Match"), etag)) {
      const visible = await readOrNull(
        database
          .select({ id: attachments.id })
          .from(attachments)
          .where(visibleToActor(database, actor.id, id)),
        actor.id,
        id,
      );
      if (!visible) return couldNotReadAttachment(context);
      if (!visible[0]) return noSuchAttachment(context);
      return context.body(null, 304, {
        ETag: etag,
        "Cache-Control": ATTACHMENT_CACHE_CONTROL,
      });
    }

    if (context.req.method === "HEAD") {
      const probed = await readOrNull(
        database
          .select({
            name: attachments.name,
            mimeType: attachments.mimeType,
            sizeBytes: attachments.sizeBytes,
          })
          .from(attachments)
          .where(visibleToActor(database, actor.id, id)),
        actor.id,
        id,
      );
      if (!probed) return couldNotReadAttachment(context);
      const metadata = probed[0];
      if (!metadata) return noSuchAttachment(context);
      return context.body(null, 200, {
        ...attachmentHeaders(metadata, etag),
        "Content-Length": String(metadata.sizeBytes),
      });
    }

    const rows = await readOrNull(
      database
        .select({
          name: attachments.name,
          mimeType: attachments.mimeType,
          bytes: attachments.bytes,
        })
        .from(attachments)
        .where(visibleToActor(database, actor.id, id)),
      actor.id,
      id,
    );
    if (!rows) return couldNotReadAttachment(context);
    const row = rows[0];
    if (!row) return noSuchAttachment(context);

    const bytes = new Uint8Array(
      row.bytes.buffer as ArrayBuffer,
      row.bytes.byteOffset,
      row.bytes.byteLength,
    );
    return context.body(bytes, 200, attachmentHeaders(row, etag));
  });

  routes.delete("/:id", requireUser, async (context) => {
    const actor = context.var.actor;
    const id = context.req.param("id");
    if (!isUuidShaped(id)) return noSuchAttachment(context);

    const removed = await database
      .delete(attachments)
      .where(
        and(
          eq(attachments.id, id),
          eq(attachments.uploadedBy, actor.id),
          isNull(attachments.attachedAt),
          exists(
            database
              .select({ member: sql`1` })
              .from(channelMemberships)
              .innerJoin(
                channels,
                eq(channels.id, channelMemberships.channelId),
              )
              .where(
                and(
                  eq(channelMemberships.channelId, attachments.channelId),
                  eq(channelMemberships.userId, actor.id),
                  isNull(channels.deletedAt),
                ),
              ),
          ),
        ),
      )
      .returning({ id: attachments.id })
      .catch((error: unknown) => {
        console.error(
          `Could not withdraw attachment ${id} for ${actor.id}.`,
          error,
        );
        return null;
      });

    if (!removed) {
      return context.json(
        { error: "Couldn't remove that attachment. Try again." },
        503,
      );
    }
    if (removed.length > 0) return context.body(null, 204);

    const rows = await database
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
          eq(channelMemberships.userId, actor.id),
        ),
      )
      .where(and(eq(attachments.id, id), eq(attachments.uploadedBy, actor.id)))
      .catch((error: unknown) => {
        console.error(
          `Could not explain a refused withdrawal of ${id} for ${actor.id}.`,
          error,
        );
        return null;
      });

    if (!rows) {
      return context.json(
        { error: "Couldn't remove that attachment. Try again." },
        503,
      );
    }
    if (!rows[0]) return noSuchAttachment(context);

    return context.json(
      { error: "This attachment is already part of a sent message." },
      409,
    );
  });

  return routes;
}
