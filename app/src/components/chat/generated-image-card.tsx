import {
  getProviderEntry,
  type ImageAspectRatio,
} from "@openbot/shared/provider-registry";
import {
  IconAlertTriangle,
  IconDownload,
  IconPhoto,
  IconSparkles,
} from "@tabler/icons-react";
import { useState } from "react";
import { AttachmentLightbox } from "@/components/channels/attachment-view";
import { Button } from "@/components/ui/button";
import { attachmentAddress, attachmentUrl } from "@/lib/channels/attachments";
import { fileSize } from "@/lib/computers/sent-file";
import type { ToolPartLike } from "./tool-part-renderer";

type GeneratedImageSuccess = {
  ok: true;
  attachmentId: string;
  url: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  title?: string;
  provider?: string;
  model?: string;
};

type GeneratedImageFailure = {
  ok: false;
  error: string;
};

type ParsedImageOutput = GeneratedImageSuccess | GeneratedImageFailure | null;

// Stored attachment URL prefix derived from `@openbot/shared/attachments` so the
// check stays in sync with server attachment URLs and client-boundary rules.
const ATTACHMENT_URL_PREFIX = attachmentUrl("");

/**
 * Strictly accepts only stored attachment paths (`/api/attachments/<id>`), rejecting external
 * URLs, protocol-relative URLs, data URIs, and path traversal sequences.
 */
export function isSafeGeneratedAttachmentUrl(url: string): boolean {
  if (!url.startsWith(ATTACHMENT_URL_PREFIX)) return false;
  const remainder = url.slice(ATTACHMENT_URL_PREFIX.length);
  if (!remainder || remainder.startsWith("/")) return false;
  if (remainder.includes("..") || remainder.includes("\\")) return false;
  return true;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseGeneratedImageOutput(output: unknown): ParsedImageOutput {
  const data = asRecord(output);
  if (data.ok === false) {
    return {
      ok: false,
      error:
        typeof data.error === "string" && data.error.trim()
          ? data.error.trim()
          : "Image generation failed.",
    };
  }
  if (data.ok !== true) return null;
  if (
    typeof data.attachmentId !== "string" ||
    !data.attachmentId.trim() ||
    typeof data.url !== "string" ||
    typeof data.filename !== "string" ||
    typeof data.mimeType !== "string" ||
    typeof data.sizeBytes !== "number" ||
    !Number.isFinite(data.sizeBytes)
  ) {
    return null;
  }
  return {
    ok: true,
    attachmentId: data.attachmentId,
    url: data.url,
    filename: data.filename,
    mimeType: data.mimeType,
    sizeBytes: data.sizeBytes,
    ...(typeof data.title === "string" && data.title.trim()
      ? { title: data.title.trim() }
      : {}),
    ...(typeof data.provider === "string" && data.provider.trim()
      ? { provider: data.provider.trim() }
      : {}),
    ...(typeof data.model === "string" && data.model.trim()
      ? { model: data.model.trim() }
      : {}),
  };
}

function aspectClassFor(ratio: unknown): string {
  switch (ratio as ImageAspectRatio | undefined) {
    case "16:9":
      return "aspect-video";
    case "9:16":
      return "aspect-[9/16] max-w-[260px]";
    case "4:3":
      return "aspect-[4/3]";
    case "3:4":
      return "aspect-[3/4] max-w-[320px]";
    default:
      return "aspect-square";
  }
}

function modelBadgeText(provider?: string, model?: string): string | null {
  const providerName = getProviderEntry(provider)?.displayName ?? provider;
  if (providerName && model) return `${providerName} · ${model}`;
  if (model) return model;
  if (providerName) return providerName;
  return null;
}

/**
 * Inline generated/edited image card for `generate_image` tool calls.
 *
 * Renders loading (`Generating image…` / `Editing image…`), completed (rounded preview with
 * click-to-expand lightbox, Download button, caption and model badge), and error states.
 */
export function GeneratedImageCard({ part }: { part: ToolPartLike }) {
  const [failedToLoad, setFailedToLoad] = useState(false);
  const input = asRecord(part.input);
  const isEditing =
    Array.isArray(input.referenceImages) && input.referenceImages.length > 0;
  const inputTitle =
    typeof input.title === "string" && input.title.trim()
      ? input.title.trim()
      : undefined;
  const promptPreview =
    typeof input.prompt === "string" && input.prompt.trim()
      ? input.prompt.trim()
      : undefined;
  const aspectClass = aspectClassFor(input.aspectRatio);

  const isLoading =
    part.state === "input-streaming" || part.state === "input-available";

  if (isLoading) {
    return (
      <div
        aria-busy="true"
        aria-live="polite"
        className="my-2 w-full max-w-md overflow-hidden rounded-card border border-hairline bg-card"
        data-slot="generated-image-card"
        data-state="loading"
      >
        <div
          className={`relative flex w-full flex-col items-center justify-center gap-2.5 bg-muted/60 p-6 text-center ${aspectClass}`}
        >
          <div className="grid size-10 place-items-center rounded-full border border-hairline bg-background/80 text-muted-foreground motion-safe:animate-pulse">
            <IconSparkles aria-hidden className="size-5" />
          </div>
          <p className="font-medium text-foreground text-sm">
            {isEditing ? "Editing image…" : "Generating image…"}
          </p>
          {inputTitle || promptPreview ? (
            <p className="line-clamp-2 max-w-xs text-muted-foreground text-xs">
              {inputTitle ?? promptPreview}
            </p>
          ) : null}
        </div>
      </div>
    );
  }

  if (part.state === "output-error" || part.state === "output-denied") {
    const errorMessage =
      part.state === "output-denied"
        ? "Image generation was cancelled."
        : part.errorText?.trim() || "Image generation failed.";
    return (
      <div
        className="my-2 flex w-full max-w-md items-start gap-3 rounded-card border border-destructive/50 border-dashed bg-destructive/5 p-3.5 text-destructive"
        data-slot="generated-image-card"
        data-state="error"
        role="alert"
      >
        <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 text-sm">{errorMessage}</p>
      </div>
    );
  }

  const parsed = parseGeneratedImageOutput(part.output);

  if (!parsed?.ok) {
    const errorMessage =
      parsed && !parsed.ok
        ? parsed.error
        : "The generated image could not be displayed.";
    return (
      <div
        className="my-2 flex w-full max-w-md items-start gap-3 rounded-card border border-destructive/50 border-dashed bg-destructive/5 p-3.5 text-destructive"
        data-slot="generated-image-card"
        data-state="error"
        role="alert"
      >
        <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 text-sm">{errorMessage}</p>
      </div>
    );
  }

  if (!isSafeGeneratedAttachmentUrl(parsed.url)) {
    return (
      <div
        className="my-2 flex w-full max-w-md items-start gap-3 rounded-card border border-destructive/50 border-dashed bg-destructive/5 p-3.5 text-destructive"
        data-slot="generated-image-card"
        data-state="error"
        role="alert"
      >
        <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 text-sm">
          Generated image blocked: invalid attachment URL.
        </p>
      </div>
    );
  }

  const resolvedUrl = attachmentAddress(parsed.url);
  const caption = parsed.title ?? inputTitle ?? parsed.filename;
  const badge = modelBadgeText(parsed.provider, parsed.model);

  if (failedToLoad) {
    return (
      <div
        className="my-2 flex w-full max-w-md items-start gap-3 rounded-card border border-destructive/50 border-dashed bg-destructive/5 p-3.5 text-destructive"
        data-slot="generated-image-card"
        data-state="error"
        role="alert"
      >
        <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 text-sm">{caption} is unavailable.</p>
      </div>
    );
  }

  return (
    <figure
      aria-label={`Generated image: ${caption}`}
      className="my-2 flex w-full max-w-md flex-col overflow-hidden rounded-card border border-hairline bg-card"
      data-slot="generated-image-card"
      data-state="complete"
    >
      <AttachmentLightbox filename={parsed.filename} url={resolvedUrl}>
        <img
          alt={caption}
          className="block max-h-[420px] w-full bg-muted object-contain"
          onError={() => setFailedToLoad(true)}
          src={resolvedUrl}
        />
      </AttachmentLightbox>
      <figcaption className="flex items-center justify-between gap-3 border-hairline border-t px-3.5 py-2.5">
        <div className="min-w-0 flex-1">
          <p
            className="truncate font-medium text-foreground text-sm"
            title={caption}
          >
            {caption}
          </p>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
            {badge ? (
              <span className="inline-flex max-w-full items-center gap-1 truncate">
                <IconPhoto aria-hidden className="size-3 shrink-0" />
                <span className="truncate">{badge}</span>
              </span>
            ) : null}
            {badge ? <span aria-hidden>·</span> : null}
            <span className="tabular-nums">{fileSize(parsed.sizeBytes)}</span>
          </div>
        </div>
        <Button
          aria-label={`Download ${parsed.filename}`}
          className="shrink-0 rounded-full"
          nativeButton={false}
          render={<a download={parsed.filename} href={resolvedUrl} />}
          size="sm"
          variant="outline"
        >
          <IconDownload data-icon="inline-start" />
          <span>Download</span>
        </Button>
      </figcaption>
    </figure>
  );
}
