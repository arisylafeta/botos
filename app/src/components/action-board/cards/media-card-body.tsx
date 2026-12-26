import type {
  ActionCard,
  ActionCardPreviewMediaItem,
} from "@openbot/shared/action-card";
import { IconMaximize } from "@tabler/icons-react";
import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export interface MediaCardBodyProps {
  card: ActionCard;
  resolving?: boolean;
  approveLabel?: string;
  openLabel?: string;
  dismissLabel?: string;
  onApprove?: () => void;
  onOpen?: () => void;
  onDismiss: () => void;
}

function isSafeMediaHref(url: string): boolean {
  if (url.startsWith("/api/") && !url.startsWith("//")) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isVideoItem(item: ActionCardPreviewMediaItem): boolean {
  return Boolean(item.mimeType?.startsWith("video/"));
}

export function MediaCardBody({
  card,
  resolving = false,
  approveLabel,
  openLabel = "Open",
  dismissLabel = "Dismiss",
  onApprove,
  onOpen,
  onDismiss,
}: MediaCardBodyProps) {
  const [lightboxItem, setLightboxItem] =
    useState<ActionCardPreviewMediaItem | null>(null);

  const preview = card.preview?.type === "media" ? card.preview : null;
  const items = (preview?.items ?? []).filter((item) =>
    isSafeMediaHref(item.url),
  );
  const singleCaption = items.length === 1 ? items[0]?.caption : undefined;
  const needsApproval = card.status === "needs_you" && Boolean(onApprove);
  const resolvedApproveLabel =
    approveLabel ??
    (card.ctaLabel && card.ctaLabel !== "Slide to confirm"
      ? card.ctaLabel
      : "Approve");

  return (
    <div className="flex flex-col gap-3" data-slot="media-card-body">
      {items.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div
            className={cn(
              "grid gap-1.5",
              items.length === 1 ? "grid-cols-1" : "grid-cols-2",
            )}
          >
            {items.map((item) =>
              isVideoItem(item) ? (
                <div
                  className="overflow-hidden rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))]"
                  key={`${item.url}:${item.alt}`}
                >
                  <video
                    aria-label={item.alt}
                    className={cn(
                      "block w-full bg-black/80 object-cover",
                      items.length === 1 ? "max-h-56" : "aspect-[4/3]",
                    )}
                    controls
                    playsInline
                    preload="metadata"
                    src={item.url}
                  >
                    <track kind="captions" />
                  </video>
                </div>
              ) : (
                <button
                  aria-label={`Inspect ${item.alt}`}
                  className="group relative block overflow-hidden rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] cursor-pointer"
                  key={`${item.url}:${item.alt}`}
                  onClick={() => setLightboxItem(item)}
                  type="button"
                >
                  <img
                    alt={item.alt}
                    className={cn(
                      "block w-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.02]",
                      items.length === 1
                        ? "aspect-[16/10] max-h-56"
                        : "aspect-[4/3]",
                    )}
                    loading="lazy"
                    src={item.url}
                  />
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute right-2 bottom-2 inline-flex size-6 items-center justify-center rounded-full bg-black/55 text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
                  >
                    <IconMaximize className="size-3.5" stroke={2} />
                  </span>
                </button>
              ),
            )}
          </div>

          {singleCaption ? (
            <p className="m-0 text-[11.5px] leading-[1.4] text-muted-foreground">
              {singleCaption}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {needsApproval && onApprove ? (
          <button
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-primary px-3.5 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
            disabled={resolving}
            onClick={onApprove}
            type="button"
          >
            {resolvedApproveLabel}
          </button>
        ) : onOpen ? (
          <button
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-primary px-3.5 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
            disabled={resolving}
            onClick={onOpen}
            type="button"
          >
            {openLabel}
          </button>
        ) : null}

        <button
          className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground/[0.06] px-3 text-[12px] font-medium text-foreground transition-colors hover:bg-foreground/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
          disabled={resolving}
          onClick={onDismiss}
          type="button"
        >
          {dismissLabel}
        </button>
      </div>

      <Dialog
        onOpenChange={(open) => {
          if (!open) setLightboxItem(null);
        }}
        open={lightboxItem !== null}
      >
        <DialogContent className="max-w-3xl gap-3 p-4">
          {lightboxItem ? (
            <>
              <DialogHeader className="gap-1">
                <DialogTitle className="text-[14px]">
                  {lightboxItem.alt}
                </DialogTitle>
                {lightboxItem.caption ? (
                  <DialogDescription className="text-[12px]">
                    {lightboxItem.caption}
                  </DialogDescription>
                ) : null}
              </DialogHeader>
              <div className="overflow-hidden rounded-[10px] bg-background">
                <img
                  alt={lightboxItem.alt}
                  className="block max-h-[70vh] w-full object-contain"
                  src={lightboxItem.url}
                />
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
