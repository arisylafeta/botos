import {
  type ActionCard,
  SafeMediaUrlSchema,
} from "@openbot/shared/action-card";
import { IconBrowser, IconKey, IconLogin2 } from "@tabler/icons-react";
import { useId } from "react";
import { InfoTip } from "@/components/liquid";
import { cn } from "@/lib/utils";

export interface BrowserControlCardBodyProps {
  card: ActionCard;
  resolving?: boolean;
  onTakeControl?: () => void;
  onCancel: () => void;
}

function isSafeMediaHref(url: string | undefined): url is string {
  return typeof url === "string" && SafeMediaUrlSchema.safeParse(url).success;
}

function formatTargetLabel(
  site: string | undefined,
  url: string | undefined,
): string | null {
  if (site?.trim()) return site.trim();
  if (!url?.trim()) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname + (parsed.pathname === "/" ? "" : parsed.pathname);
  } catch {
    return url.trim();
  }
}

function modePresentation(mode: "takeover" | "secret" | "sign_in") {
  switch (mode) {
    case "secret":
      return {
        badge: "Secret input",
        cta: "Enter secret",
        Icon: IconKey,
        tone: "bg-[var(--ring)]/14 text-[var(--ring)]",
      };
    case "sign_in":
      return {
        badge: "Sign in",
        cta: "Sign in",
        Icon: IconLogin2,
        tone: "bg-amber-500/14 text-amber-700 dark:text-amber-400",
      };
    default:
      return {
        badge: "Takeover",
        cta: "Take control",
        Icon: IconBrowser,
        tone: "bg-amber-500/14 text-amber-700 dark:text-amber-400",
      };
  }
}

export function BrowserControlCardBody({
  card,
  resolving = false,
  onTakeControl,
  onCancel,
}: BrowserControlCardBodyProps) {
  const unavailableHintId = useId();
  const preview =
    card.preview?.type === "browser_control" ? card.preview : null;
  const mode = preview?.mode ?? "takeover";
  const presentation = modePresentation(mode);
  const ModeIcon = presentation.Icon;
  const targetLabel = formatTargetLabel(preview?.site, preview?.url);
  const safeScreenshot = isSafeMediaHref(preview?.screenshotUrl)
    ? preview.screenshotUrl
    : null;
  const ctaLabel =
    card.ctaLabel && card.ctaLabel !== "Slide to confirm"
      ? card.ctaLabel
      : presentation.cta;

  return (
    <div
      className="flex flex-col gap-2.5"
      data-slot="browser-control-card-body"
    >
      {preview ? (
        <div className="flex flex-col gap-2 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-2.5">
          {/* Mode badge + target site */}
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full border-0 px-2 py-0.5 text-[10.5px] leading-none font-medium",
                presentation.tone,
              )}
            >
              <ModeIcon aria-hidden="true" className="size-3" stroke={2} />
              <span>{presentation.badge}</span>
            </span>
            {targetLabel ? (
              <span className="min-w-0 truncate font-mono text-[11.5px] font-medium text-foreground">
                {targetLabel}
              </span>
            ) : null}
          </div>

          {/* Reason */}
          <div className="flex items-start gap-1.5">
            <p className="m-0 line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap text-[12px] leading-[1.45] text-foreground/85">
              {preview.reason}
            </p>
            {preview.reason.length > 90 ? (
              <InfoTip
                align="end"
                className="mt-0.5"
                label="Full browser control reason"
              >
                <p className="m-0 whitespace-pre-wrap">{preview.reason}</p>
              </InfoTip>
            ) : null}
          </div>

          {/* Optional secret field label */}
          {preview.fieldLabel ? (
            <div className="flex items-baseline gap-2 text-[11.5px]">
              <span className="shrink-0 text-muted-foreground">Field</span>
              <span className="min-w-0 truncate font-medium text-foreground">
                {preview.fieldLabel}
              </span>
            </div>
          ) : null}

          {/* Optional live browser screenshot thumbnail */}
          {safeScreenshot ? (
            <div className="overflow-hidden rounded-[6px] border border-[var(--glass-hairline)] bg-background/60">
              <img
                alt={
                  targetLabel
                    ? `Browser screen for ${targetLabel}`
                    : "Browser screen preview"
                }
                className="block aspect-[16/9] max-h-44 w-full object-cover"
                loading="lazy"
                referrerPolicy="no-referrer"
                src={safeScreenshot}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            aria-describedby={!onTakeControl ? unavailableHintId : undefined}
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-primary px-3.5 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
            disabled={resolving || !onTakeControl}
            onClick={onTakeControl}
            type="button"
          >
            {ctaLabel}
          </button>
          <button
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground/[0.06] px-3 text-[12px] font-medium text-foreground transition-colors hover:bg-foreground/[0.1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
            disabled={resolving}
            onClick={onCancel}
            type="button"
          >
            Cancel
          </button>
        </div>
        {!onTakeControl ? (
          <p
            className="m-0 text-[11px] text-muted-foreground"
            id={unavailableHintId}
          >
            No live chat session is linked to this Bot yet.
          </p>
        ) : null}
      </div>
    </div>
  );
}
