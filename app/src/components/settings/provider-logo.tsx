import type { CapabilityProviderId } from "@openbot/shared/provider-registry";
import {
  IconBrandGithub,
  IconRoute,
  IconServer,
  IconTerminal2,
} from "@tabler/icons-react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { markFor } from "@/lib/marks";
import { cn } from "@/lib/utils";

const VENDORED_MARK_ID: Partial<Record<CapabilityProviderId, string>> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "google-color",
  xai: "xai",
};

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
 * Crisp provider mark used across the AI & Models Settings tabs and per-Bot image pickers.
 *
 * Uses vendored brand marks from `shared/marks` via `HarnessMark` for Anthropic, OpenAI,
 * Google Gemini, and xAI, a crisp geometric SVG for Fal.ai, and a server icon for Custom endpoints.
 */
export function ProviderLogo({
  providerId,
  name,
  size = "md",
  className,
}: {
  providerId: CapabilityProviderId;
  name: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const vendoredId = VENDORED_MARK_ID[providerId];
  const hasVendored = Boolean(vendoredId && markFor(vendoredId));

  if (size === "sm") {
    if (hasVendored && vendoredId) {
      return (
        <HarnessMark
          className={cn("size-4 shrink-0 rounded-[4px]", className)}
          id={vendoredId}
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
    if (providerId === "github-copilot") {
      return (
        <IconBrandGithub
          aria-hidden="true"
          className={cn("size-4 shrink-0 text-foreground", className)}
          data-mark={name}
          stroke={1.75}
        />
      );
    }
    if (providerId === "openrouter") {
      return (
        <IconRoute
          aria-hidden="true"
          className={cn("size-4 shrink-0 text-foreground", className)}
          data-mark={name}
          stroke={1.75}
        />
      );
    }
    if (providerId === "opencode") {
      return (
        <IconTerminal2
          aria-hidden="true"
          className={cn("size-4 shrink-0 text-foreground", className)}
          data-mark={name}
          stroke={1.75}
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
        "grid size-9 shrink-0 place-items-center rounded-[10px]",
        hasVendored
          ? "bg-background shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_8%,transparent)] dark:bg-white dark:shadow-none"
          : "bg-foreground/[0.06] text-foreground shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_8%,transparent)] dark:bg-white/[0.08]",
        className,
      )}
    >
      {hasVendored && vendoredId ? (
        <HarnessMark
          className="size-5 rounded-none dark:bg-transparent dark:p-0"
          id={vendoredId}
          name={name}
        />
      ) : providerId === "fal" ? (
        <FalMark className="size-[18px]" />
      ) : providerId === "github-copilot" ? (
        <IconBrandGithub
          aria-hidden="true"
          className="size-[18px]"
          data-mark={name}
          stroke={1.75}
        />
      ) : providerId === "openrouter" ? (
        <IconRoute
          aria-hidden="true"
          className="size-[18px]"
          data-mark={name}
          stroke={1.75}
        />
      ) : providerId === "opencode" ? (
        <IconTerminal2
          aria-hidden="true"
          className="size-[18px]"
          data-mark={name}
          stroke={1.75}
        />
      ) : (
        <IconServer className="size-[18px]" stroke={1.75} />
      )}
    </span>
  );
}
