import { MAX_IMAGE_BYTES } from "@openbot/shared/attachments";
import {
  IMAGE_ASPECT_RATIOS,
  IMAGE_RESOLUTIONS,
  type ImageAspectRatio,
  type ImageResolution,
} from "@openbot/shared/provider-registry";
import type { GrantedTool, ToolExecution } from "@openbot/toolkit/granted-tool";
import { brandOrgScope, defineTool, z } from "@openbot/toolkit/tool";
import { sniffMimeType } from "../../channels/attachment-mime";
import type { StoredAttachment } from "../../channels/attachment-parts";
import {
  type GeneratedAttachment,
  loadAttachmentForTurn,
  saveGeneratedAttachment,
} from "../../channels/attachments";
import type { Database } from "../../db/client";
import type {
  ImageProviderAdapter,
  ReferenceImageInput,
} from "../../media/image-provider";

export const GENERATE_IMAGE_TOOL = "generate_image";
export const DEFAULT_MAX_IMAGES_PER_TURN = 4;
export const MAX_REFERENCE_IMAGES = 5;
export const MAX_TOTAL_REFERENCE_BYTES = 20 * 1024 * 1024;

const ALLOWED_OUTPUT_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

export const generateImageInputSchema = z
  .object({
    prompt: z
      .string()
      .trim()
      .min(1, "Prompt must not be empty.")
      .max(4000, "Prompt must be at most 4000 characters."),
    referenceImages: z
      .array(
        z.string().uuid("Each reference image must be an attachment UUID."),
      )
      .max(
        MAX_REFERENCE_IMAGES,
        `At most ${MAX_REFERENCE_IMAGES} reference images may be provided.`,
      )
      .optional(),
    aspectRatio: z.enum(IMAGE_ASPECT_RATIOS).optional(),
    resolution: z.enum(IMAGE_RESOLUTIONS).optional(),
    title: z
      .string()
      .trim()
      .max(120, "Title must be at most 120 characters.")
      .optional(),
  })
  .strict();

export type GenerateImageInput = z.infer<typeof generateImageInputSchema>;

export type CreateGenerateImageToolDeps = {
  provider: ImageProviderAdapter;
  loadReferenceAttachment: (id: string) => Promise<StoredAttachment | null>;
  saveAttachment: (input: {
    filename: string;
    bytes: Uint8Array;
  }) => Promise<GeneratedAttachment>;
  maxImagesPerTurn?: number;
  defaultAspectRatio?: ImageAspectRatio;
  defaultResolution?: ImageResolution;
  turnCounter?: { reserved: number };
};

function buildFilename(title: string | undefined, mimeType: string): string {
  const ext =
    mimeType === "image/jpeg"
      ? "jpg"
      : mimeType === "image/webp"
        ? "webp"
        : "png";
  const slug = (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${slug || "generated-image"}.${ext}`;
}

function abortSignalFrom(execution?: ToolExecution): AbortSignal | undefined {
  if (!execution) return undefined;
  const candidate = execution as ToolExecution & { abortSignal?: AbortSignal };
  return candidate.signal ?? candidate.abortSignal;
}

const generateImageManifest = defineTool<
  typeof generateImageInputSchema,
  CreateGenerateImageToolDeps
>({
  name: "generate_image",
  label: "Generate an image",
  toolset: "media",
  deferred: true,
  description:
    "Generate a new image or edit existing reference images from this conversation. " +
    "Pass attachment UUIDs in `referenceImages` (up to 5 images from the current conversation) to edit or combine them. " +
    "Returns compact metadata and the attachment URL displayed inline to the user.",
  promptSnippet:
    "Generate a new image or edit up to 5 reference attachment images.",
  promptGuidelines: [
    "Pass only conversation attachment UUIDs in referenceImages.",
  ],
  access: "write",
  actionKind: "publishing",
  input: generateImageInputSchema,
  async execute(args, ctx) {
    const deps = ctx.deps;
    const maxPerTurn = Math.max(
      1,
      deps.maxImagesPerTurn ?? DEFAULT_MAX_IMAGES_PER_TURN,
    );
    const counter = deps.turnCounter;
    // Reserve slot synchronously BEFORE any await so parallel calls cannot race past maxPerTurn.
    if (counter) {
      if (counter.reserved >= maxPerTurn) {
        return {
          content: JSON.stringify({
            ok: false,
            error: `Image generation limit reached (maximum ${maxPerTurn} images per turn).`,
          }),
        };
      }
      counter.reserved += 1;
    }

    const { prompt, referenceImages, aspectRatio, resolution, title } = args;
    try {
      const loadedReferences: ReferenceImageInput[] = [];
      let totalReferenceBytes = 0;

      for (const id of referenceImages ?? []) {
        const attachment = await deps.loadReferenceAttachment(id);
        if (!attachment) {
          return {
            content: JSON.stringify({
              ok: false,
              error: `Reference image "${id}" was not found or is not accessible in this conversation.`,
            }),
          };
        }
        if (!attachment.mimeType.toLowerCase().startsWith("image/")) {
          return {
            content: JSON.stringify({
              ok: false,
              error: `Reference attachment "${id}" is not an image (${attachment.mimeType}).`,
            }),
          };
        }
        totalReferenceBytes += attachment.bytes.byteLength;
        if (totalReferenceBytes > MAX_TOTAL_REFERENCE_BYTES) {
          return {
            content: JSON.stringify({
              ok: false,
              error: "Reference images exceed the 20 MiB total size limit.",
            }),
          };
        }
        loadedReferences.push({
          bytes: attachment.bytes,
          mimeType: attachment.mimeType,
          name: attachment.name,
        });
      }

      const effectiveAspectRatio = aspectRatio ?? deps.defaultAspectRatio;
      const effectiveResolution = resolution ?? deps.defaultResolution;
      const generated = await deps.provider.generate({
        prompt,
        ...(loadedReferences.length > 0
          ? { referenceImages: loadedReferences }
          : {}),
        ...(effectiveAspectRatio ? { aspectRatio: effectiveAspectRatio } : {}),
        ...(effectiveResolution ? { resolution: effectiveResolution } : {}),
        signal: ctx.signal,
      });

      if (generated.bytes.byteLength === 0) {
        return {
          content: JSON.stringify({
            ok: false,
            error: "Image provider returned empty image bytes.",
          }),
        };
      }
      if (generated.bytes.byteLength > MAX_IMAGE_BYTES) {
        return {
          content: JSON.stringify({
            ok: false,
            error: `Generated image exceeds the ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))} MiB limit.`,
          }),
        };
      }
      const sniffedMime = sniffMimeType(generated.bytes, "");
      if (!ALLOWED_OUTPUT_MIME.has(sniffedMime)) {
        return {
          content: JSON.stringify({
            ok: false,
            error: `Generated image format (${sniffedMime}) is not supported. Only PNG, JPEG, and WebP are allowed.`,
          }),
        };
      }
      const saved = await deps.saveAttachment({
        filename: buildFilename(title, sniffedMime),
        bytes: generated.bytes,
      });
      const payload = {
        ok: true,
        attachmentId: saved.id,
        url: saved.url,
        filename: saved.name,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        ...(title ? { title } : {}),
        provider: generated.provider,
        model: generated.model,
      };
      return { content: JSON.stringify(payload), details: payload };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Image generation failed.";
      return { content: JSON.stringify({ ok: false, error: message }) };
    }
  },
});

export default generateImageManifest;

const SYSTEM_SCOPE = brandOrgScope({
  orgId: "default",
  actorId: "system",
  role: "user",
});

export const createGenerateImageTool = (
  deps: CreateGenerateImageToolDeps,
): GrantedTool => {
  const turnCounter = deps.turnCounter ?? { reserved: 0 };
  const boundDeps = { ...deps, turnCounter };
  return {
    name: GENERATE_IMAGE_TOOL,
    ref: `media/${GENERATE_IMAGE_TOOL}`,
    description: generateImageManifest.description,
    parameters: generateImageInputSchema,
    concurrent: true,
    execute: async (rawArgs, execution) => {
      const parsed = generateImageInputSchema.safeParse(rawArgs);
      if (!parsed.success) {
        const message =
          parsed.error.issues[0]?.message ?? "Invalid image generation input.";
        return JSON.stringify({ ok: false, error: message });
      }
      const res = await generateImageManifest.execute(parsed.data, {
        scope: SYSTEM_SCOPE,
        signal: abortSignalFrom(execution) ?? new AbortController().signal,
        deps: boundDeps,
        safeFetch: fetch,
      });
      return res.content;
    },
  };
};

export const createGenerateImageToolForTurn = (input: {
  db: Database;
  actorId: string;
  threadId: string;
  channelId?: string;
  provider: ImageProviderAdapter;
  maxImagesPerTurn?: number;
  defaultAspectRatio?: ImageAspectRatio;
  defaultResolution?: ImageResolution;
}): GrantedTool =>
  createGenerateImageTool({
    provider: input.provider,
    loadReferenceAttachment: (id) =>
      loadAttachmentForTurn(
        input.db,
        { actorId: input.actorId, threadId: input.threadId },
        id,
      ),
    saveAttachment: ({ filename, bytes }) =>
      saveGeneratedAttachment(input.db, {
        actorId: input.actorId,
        threadId: input.threadId,
        ...(input.channelId ? { channelId: input.channelId } : {}),
        filename,
        bytes,
      }),
    maxImagesPerTurn: input.maxImagesPerTurn,
    defaultAspectRatio: input.defaultAspectRatio,
    defaultResolution: input.defaultResolution,
  });
