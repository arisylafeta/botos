import { IconServer } from "@tabler/icons-react";
import { useState } from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { faviconFor } from "@/lib/connections/brand-logos";
import { markFor } from "@/lib/marks";
import { cn } from "@/lib/utils";

const VENDORED_MARK_ID: ReadonlyMap<string, string> = new Map([
  ["anthropic", "anthropic"],
  ["openai", "openai"],
  ["openai-codex", "openai"],
  ["google", "google-color"],
  ["xai", "xai"],
  ["amazon-bedrock", "aws"],
  ["azure-openai-responses", "azure"],
]);

/**
 * Geometric Fal.ai emblem drawn in `currentColor` for consistent monochrome/high-contrast rendering.
 */
function FalMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={cn("shrink-0", className)}
      fill="none"
      viewBox="0 0 24 24"
    >
      <path
        clipRule="evenodd"
        d="M15.4 3.2c1.1 0 2.02.83 2.13 1.92a5.5 5.5 0 0 0 4.35 4.86c1.08.2 1.87 1.14 1.87 2.24v.04c0 1.1-.79 2.04-1.87 2.24a5.5 5.5 0 0 0-4.35 4.86c-.11 1.09-1.03 1.92-2.13 1.92H8.6c-1.1 0-2.02-.83-2.13-1.92a5.5 5.5 0 0 0-4.35-4.86A2.27 2.27 0 0 1 .25 12.26v-.04c0-1.1.79-2.04 1.87-2.24a5.5 5.5 0 0 0 4.35-4.86C6.58 4.03 7.5 3.2 8.6 3.2h6.8ZM12 7.75a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z"
        fill="currentColor"
        fillRule="evenodd"
      />
    </svg>
  );
}

/**
 * Crisp provider mark used across the AI & Models Settings tabs and per-Bot pickers.
 *
 * Uses vendored brand marks from `shared/marks` via `HarnessMark` for Anthropic, OpenAI,
 * Google Gemini, xAI, AWS Bedrock, and Azure OpenAI; a crisp geometric SVG for Fal.ai;
 * real vendor domain marks for additional Pi providers; and a server icon fallback.
 */
export function ProviderLogo({
  providerId,
  name,
  domain,
  vendoredMarkId,
  darkMark = false,
  size = "md",
  className,
}: {
  providerId: string;
  name: string;
  /** Vendor domain for resolving a crisp favicon when no vendored SVG exists. */
  domain?: string;
  /** Optional explicit vendored mark id in `shared/marks`. */
  vendoredMarkId?: string;
  /** Keep a light plate behind dark-on-transparent logos in dark mode. */
  darkMark?: boolean;
  size?: "sm" | "md";
  className?: string;
}) {
  const [faviconFailed, setFaviconFailed] = useState(false);
  const resolvedVendoredId = vendoredMarkId ?? VENDORED_MARK_ID.get(providerId);
  const hasVendored = Boolean(
    resolvedVendoredId && markFor(resolvedVendoredId),
  );
  const faviconUrl =
    !hasVendored && providerId !== "fal" && domain && !faviconFailed
      ? faviconFor(domain)
      : null;

  if (size === "sm") {
    if (hasVendored && resolvedVendoredId) {
      return (
        <HarnessMark
          className={cn("size-4 shrink-0 rounded-[4px]", className)}
          id={resolvedVendoredId}
          name={name}
        />
      );
    }
    if (providerId === "fal") {
      return (
        <span
          aria-hidden="true"
          className={cn(
            "inline-grid size-4 shrink-0 place-items-center text-foreground",
            className,
          )}
          data-mark={name}
        >
          <FalMark className="size-3.5" />
        </span>
      );
    }
    if (faviconUrl) {
      return (
        <img
          alt=""
          className={cn(
            "size-4 shrink-0 rounded-[4px] object-contain",
            className,
          )}
          data-mark={name}
          decoding="async"
          draggable={false}
          loading="lazy"
          onError={() => setFaviconFailed(true)}
          referrerPolicy="no-referrer"
          src={faviconUrl}
        />
      );
    }
    return (
      <IconServer
        aria-hidden="true"
        className={cn("size-4 shrink-0 text-muted-foreground", className)}
        data-mark={name}
        stroke={1.75}
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid size-9 shrink-0 place-items-center overflow-hidden rounded-[10px]",
        hasVendored
          ? "bg-background shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_8%,transparent)] dark:bg-white dark:shadow-none"
          : faviconUrl
            ? cn(
                "bg-white/95 shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_8%,transparent)] dark:bg-white/[0.08] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.08)]",
                darkMark && "dark:bg-white/95",
              )
            : "bg-foreground/[0.06] text-foreground shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_8%,transparent)] dark:bg-white/[0.08]",
        className,
      )}
    >
      {hasVendored && resolvedVendoredId ? (
        <HarnessMark
          className="size-5 rounded-none dark:bg-transparent dark:p-0"
          id={resolvedVendoredId}
          name={name}
        />
      ) : providerId === "fal" ? (
        <FalMark className="size-[18px]" />
      ) : faviconUrl ? (
        <img
          alt=""
          className="size-5 rounded-[4px] object-contain"
          data-mark={name}
          decoding="async"
          draggable={false}
          loading="lazy"
          onError={() => setFaviconFailed(true)}
          referrerPolicy="no-referrer"
          src={faviconUrl}
        />
      ) : (
        <IconServer className="size-[18px]" stroke={1.75} />
      )}
    </span>
  );
}
