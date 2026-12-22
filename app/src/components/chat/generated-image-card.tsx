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
import { useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { AttachmentLightbox } from "@/components/channels/attachment-view";
import { Button } from "@/components/ui/button";
import { attachmentAddress, attachmentUrl } from "@/lib/channels/attachments";
import { fileSize } from "@/lib/computers/sent-file";
import { cn } from "@/lib/utils";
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
 * Tactile liquid-light diffusion backdrop shown while the model is generating/editing an image,
 * and kept underneath the arriving `<img>` until `onLoad` settles so the image de-blurs in smoothly
 * with zero flash or layout shift.
 */
function GeneratingCanvas({
  aspectClass,
  caption,
  isEditing,
  showLabel,
  className,
}: {
  aspectClass?: string;
  caption?: string;
  isEditing: boolean;
  showLabel: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "gen-img-canvas relative flex w-full flex-col items-center justify-center overflow-hidden p-6 text-center",
        aspectClass,
        className,
      )}
    >
      {/* Multi-layer diffusing luminance field */}
      <div aria-hidden className="gen-img-orb gen-img-orb-a" />
      <div aria-hidden className="gen-img-orb gen-img-orb-b" />
      <div aria-hidden className="gen-img-orb gen-img-orb-c" />
      {/* Gentle sweeping specular light wave */}
      <div aria-hidden className="gen-img-sweep" />
      {/* Inner optical specular vignette */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 shadow-[inset_0_1px_0_rgb(255_255_255/0.24),inset_0_0_0_1px_rgb(255_255_255/0.06)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),inset_0_0_0_1px_rgb(255_255_255/0.05)]"
      />

      {showLabel ? (
        <div className="relative z-10 flex max-w-full flex-col items-center gap-3">
          <div className="liquid-float inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 shadow-sm">
            <IconSparkles
              aria-hidden
              className="size-4 shrink-0 text-primary motion-safe:animate-pulse"
              stroke={1.75}
            />
            <span className="font-medium text-[13px] text-foreground tracking-[-0.01em]">
              {isEditing ? "Editing image…" : "Generating image…"}
            </span>
          </div>
          {caption ? (
            <p className="line-clamp-2 max-w-[260px] text-muted-foreground text-xs leading-4">
              {caption}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function GeneratedImageError({ message }: { message: string }) {
  return (
    <div
      className="liquid-surface my-2 flex w-full max-w-md items-start gap-2.5 rounded-[16px] border-destructive/30 bg-destructive/[0.06] px-3.5 py-3 text-destructive"
      data-slot="generated-image-card"
      data-state="error"
      role="alert"
    >
      <IconAlertTriangle
        aria-hidden
        className="mt-0.5 size-4 shrink-0"
        stroke={1.75}
      />
      <p className="min-w-0 text-[13px] leading-5">{message}</p>
    </div>
  );
}

/**
 * Inline generated/edited image card for `generate_image` tool calls.
 *
 * Renders a living diffusing canvas while generating/editing (`Generating image…` / `Editing image…`),
 * smoothly de-blurs the image into focus once `<img>` loads, and finishes with a Supabots Liquid Glass
 * card frame, click-to-expand lightbox, Download pill, caption, and model badge.
 */
export function GeneratedImageCard({ part }: { part: ToolPartLike }) {
  const [failedToLoad, setFailedToLoad] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const reducedMotion = useReducedMotion();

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

  const parsed = isLoading ? null : parseGeneratedImageOutput(part.output);
  const resolvedUrl =
    parsed?.ok && isSafeGeneratedAttachmentUrl(parsed.url)
      ? attachmentAddress(parsed.url)
      : null;

  // Reset load/error state if a new image URL arrives, and immediately reveal cached images.
  useEffect(() => {
    setFailedToLoad(false);
    const el = imgRef.current;
    if (resolvedUrl && el?.complete && el.naturalWidth > 0) {
      setImageLoaded(true);
    } else {
      setImageLoaded(false);
    }
  }, [resolvedUrl]);

  if (isLoading) {
    return (
      <div
        aria-busy="true"
        aria-live="polite"
        className="liquid-surface my-2 w-full max-w-md overflow-hidden rounded-[18px]"
        data-slot="generated-image-card"
        data-state="loading"
      >
        <GeneratingCanvas
          aspectClass={aspectClass}
          caption={inputTitle ?? promptPreview}
          isEditing={isEditing}
          showLabel
        />
      </div>
    );
  }

  if (part.state === "output-error" || part.state === "output-denied") {
    const errorMessage =
      part.state === "output-denied"
        ? "Image generation was cancelled."
        : part.errorText?.trim() || "Image generation failed.";
    return <GeneratedImageError message={errorMessage} />;
  }

  if (!parsed?.ok) {
    const errorMessage =
      parsed && !parsed.ok
        ? parsed.error
        : "The generated image could not be displayed.";
    return <GeneratedImageError message={errorMessage} />;
  }

  if (!resolvedUrl) {
    return (
      <GeneratedImageError message="Generated image blocked: invalid attachment URL." />
    );
  }

  const caption = parsed.title ?? inputTitle ?? parsed.filename;
  const badge = modelBadgeText(parsed.provider, parsed.model);

  if (failedToLoad) {
    return <GeneratedImageError message={`${caption} is unavailable.`} />;
  }

  const revealed = imageLoaded || Boolean(reducedMotion);

  return (
    <figure
      aria-label={`Generated image: ${caption}`}
      className="liquid-surface group my-2 flex w-full max-w-md flex-col overflow-hidden rounded-[18px]"
      data-image-loaded={imageLoaded ? "true" : "false"}
      data-slot="generated-image-card"
      data-state="complete"
    >
      <div
        className={cn(
          "relative w-full overflow-hidden",
          !imageLoaded && aspectClass,
        )}
      >
        {/* Keep the diffusing canvas underneath until the image finishes decoding & fades in */}
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-0 transition-opacity duration-[420ms] ease-out motion-reduce:transition-none",
            revealed ? "opacity-0" : "opacity-100",
          )}
        >
          <GeneratingCanvas
            className="h-full w-full"
            isEditing={isEditing}
            showLabel={false}
          />
        </div>

        <AttachmentLightbox filename={parsed.filename} url={resolvedUrl}>
          <img
            alt={caption}
            className={cn(
              "relative z-10 block max-h-[420px] w-full object-contain",
              "transition-[opacity,filter,transform] duration-[520ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none",
              revealed
                ? "scale-100 opacity-100 blur-0"
                : "scale-[1.035] opacity-0 blur-[18px]",
            )}
            onError={() => setFailedToLoad(true)}
            onLoad={() => setImageLoaded(true)}
            ref={imgRef}
            src={resolvedUrl}
          />
        </AttachmentLightbox>
      </div>

      <figcaption className="flex items-center justify-between gap-3 border-foreground/[0.07] border-t px-3.5 py-2.5 dark:border-white/[0.07]">
        <div className="min-w-0 flex-1">
          <p
            className="truncate font-medium text-[13px] text-foreground leading-5"
            title={caption}
          >
            {caption}
          </p>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground leading-4">
            {badge ? (
              <span className="inline-flex max-w-full items-center gap-1 truncate">
                <IconPhoto
                  aria-hidden
                  className="size-3 shrink-0"
                  stroke={1.75}
                />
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
          variant="secondary"
        >
          <IconDownload data-icon="inline-start" stroke={1.75} />
          <span>Download</span>
        </Button>
      </figcaption>
    </figure>
  );
}
