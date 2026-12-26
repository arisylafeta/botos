import {
  classifyAttachment,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  namesNoFormat,
} from "@openbot/shared/attachments";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { channelMemberships, channels } from "../db/schema";
import { sniffMimeType } from "./attachment-mime";

export const MAX_STAGED_ATTACHMENTS_PER_UPLOADER =
  4 * MAX_ATTACHMENTS_PER_MESSAGE;

const LEGACY_UPLOAD_GROUP = "legacy";
const MAX_UPLOAD_GROUP_LENGTH = 128;
const MAX_FILENAME_BYTES = 255;
const utf8 = new TextEncoder();

type InsertedAttachment = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
};

type UploadAttempt = {
  id: string | null;
  name: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  waiting: number;
  held: number;
  isMember: boolean;
};

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(0)}MB`;
}

function uploadGroupOf(formData: FormData): string {
  const value = formData.get("uploadGroup");
  if (typeof value !== "string") return LEGACY_UPLOAD_GROUP;
  if (value.length === 0 || value.length > MAX_UPLOAD_GROUP_LENGTH) {
    return LEGACY_UPLOAD_GROUP;
  }
  return value.includes("\u0000") ? LEGACY_UPLOAD_GROUP : value;
}

function withinFilenameLimit(name: string): string {
  if (utf8.encode(name).length <= MAX_FILENAME_BYTES) return name;
  let kept = "";
  let bytes = 0;
  for (const character of name) {
    const size = utf8.encode(character).length;
    if (bytes + size > MAX_FILENAME_BYTES) break;
    bytes += size;
    kept += character;
  }
  return kept;
}

function describeType(mimeType: string): string {
  return namesNoFormat(mimeType) ? "" : ` (${mimeType})`;
}

export function createChannelAttachmentRoutes(
  database: Database,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
): Hono<{ Variables: AppVariables }> {
  const routes = new Hono<{ Variables: AppVariables }>();

  routes.post("/:channelId/attachments", requireUser, async (context) => {
    const actor = context.var.actor;
    const channelId = context.req.param("channelId");

    const membership = await database
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, actor.id),
        ),
      )
      .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
      .catch((error: unknown) => {
        console.error(
          `Could not check ${actor.id}'s membership of ${channelId} for an upload.`,
          error,
        );
        return null;
      });

    if (!membership) {
      return context.json(
        { error: "Couldn't upload that file. Try again." },
        503,
      );
    }
    if (membership.length === 0) {
      return context.json({ error: "You're not in this conversation." }, 403);
    }

    const formData = await context.req.formData().catch(() => null);
    if (!formData) {
      return context.json(
        { error: 'Send the file as multipart form data under a "file" field.' },
        400,
      );
    }
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return context.json(
        { error: 'Attach a file under the "file" field.' },
        400,
      );
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const mimeType = sniffMimeType(bytes, file.type);
    const kind = classifyAttachment(mimeType);
    const name = withinFilenameLimit(file.name);

    if (kind === "unsupported-image") {
      const error =
        mimeType === "image/svg+xml"
          ? `'${name}' can't be attached. SVG files aren't accepted.`
          : `'${name}' can't be attached. Supabots can't read ${mimeType} images.`;
      return context.json({ error }, 415);
    }
    if (kind === "unsupported") {
      return context.json(
        {
          error: `'${name}' isn't a file type Supabots can read${describeType(mimeType)}.`,
        },
        415,
      );
    }
    if (kind === "image" && bytes.byteLength > MAX_IMAGE_BYTES) {
      return context.json(
        {
          error: `'${name}' is larger than the ${megabytes(MAX_IMAGE_BYTES)} limit for images.`,
        },
        413,
      );
    }
    if (kind === "text" && bytes.byteLength > MAX_FILE_BYTES) {
      return context.json(
        {
          error: `'${name}' is larger than the ${megabytes(MAX_FILE_BYTES)} limit for files.`,
        },
        413,
      );
    }

    const uploadGroup = uploadGroupOf(formData);

    const outcome = await database
      .transaction(async (transaction) => {
        await transaction.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`attachment-cap-${actor.id}`}))`,
        );

        const [attempt] = (await transaction.execute(sql`
        with membership as (
          select channels.id
          from channels
          join channel_memberships
            on channel_memberships.channel_id = channels.id
            and channel_memberships.user_id = ${actor.id}::text
          where channels.id = ${channelId}::text
            and channels.deleted_at is null
        ),
        staged as (
          select count(*)::int as waiting
          from attachments
          where attachments.channel_id = ${channelId}::text
            and attachments.uploaded_by = ${actor.id}::text
            and attachments.upload_group = ${uploadGroup}::text
            and attachments.attached_at is null
        ),
        held as (
          select count(*)::int as waiting
          from attachments
          where attachments.uploaded_by = ${actor.id}::text
            and attachments.attached_at is null
        ),
        written as (
          insert into attachments (channel_id, uploaded_by, upload_group, name, mime_type, size_bytes, bytes)
          select
            membership.id,
            ${actor.id}::text,
            ${uploadGroup}::text,
            ${name}::text,
            ${mimeType}::text,
            ${bytes.byteLength}::integer,
            ${Buffer.from(bytes)}::bytea
          from membership, staged, held
          where staged.waiting < ${MAX_ATTACHMENTS_PER_MESSAGE}::integer
            and held.waiting < ${MAX_STAGED_ATTACHMENTS_PER_UPLOADER}::integer
          returning id, name, mime_type, size_bytes
        )
        select
          written.id as "id",
          written.name as "name",
          written.mime_type as "mimeType",
          written.size_bytes as "sizeBytes",
          staged.waiting as "waiting",
          held.waiting as "held",
          exists (select 1 from membership) as "isMember"
        from staged
        cross join held
        left join written on true
      `)) as unknown as UploadAttempt[];

        if (attempt.id !== null) {
          return {
            inserted: {
              id: attempt.id,
              name: attempt.name as string,
              mimeType: attempt.mimeType as string,
              sizeBytes: attempt.sizeBytes as number,
            } satisfies InsertedAttachment,
          };
        }

        if (!attempt.isMember) return { forbidden: true } as const;
        if (attempt.waiting >= MAX_ATTACHMENTS_PER_MESSAGE) {
          return { staged: attempt.waiting };
        }
        return { held: attempt.held };
      })
      .catch((error: unknown) => {
        console.error(
          `Could not store an attachment for ${actor.id} in ${channelId} (${mimeType}, ${bytes.byteLength} bytes).`,
          error,
        );
        return { unavailable: true } as const;
      });

    if ("unavailable" in outcome) {
      return context.json(
        { error: "Couldn't upload that file. Try again." },
        503,
      );
    }
    if ("forbidden" in outcome) {
      return context.json({ error: "You're not in this conversation." }, 403);
    }
    if ("staged" in outcome) {
      return context.json(
        {
          error: `You can attach ${MAX_ATTACHMENTS_PER_MESSAGE} files to a message, and ${outcome.staged} are already waiting to send.`,
        },
        409,
      );
    }
    if ("held" in outcome) {
      return context.json(
        {
          error: `You have ${outcome.held} files waiting to send across your conversations, which is the limit. Send or remove some first. Files in a conversation you can't open anymore have to be cleared by an admin.`,
        },
        409,
      );
    }

    return context.json(outcome.inserted, 201);
  });

  return routes;
}
