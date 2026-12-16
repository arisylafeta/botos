import {
  IconAlertTriangle,
  IconCircleCheck,
  IconInfoCircle,
  IconRefresh,
} from "@tabler/icons-react";
import type * as React from "react";
import { surface } from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Tone = "error" | "warning" | "info" | "success";

const ICON: Record<Tone, React.ComponentType<{ className?: string }>> = {
  error: IconAlertTriangle,
  warning: IconAlertTriangle,
  info: IconInfoCircle,
  success: IconCircleCheck,
};

const ICON_COLOR: Record<Tone, string> = {
  error: "text-destructive",
  warning: "text-warning",
  info: "text-muted-foreground",
  success: "text-success",
};

/**
 * A notice inside a form's card: a caution under a field, a save the server refused. The page-level
 * `InlineNotice` is a card of its own, and a card in a card is two frames around one sentence, so in
 * here the same icon and words sit on the inset surface.
 */
export function InsetNotice({
  children,
  className,
  tone = "error",
  ...props
}: {
  children: React.ReactNode;
  tone?: Tone;
} & React.ComponentProps<"div">) {
  const Icon = ICON[tone];
  return (
    <div
      className={cn(
        surface.inset,
        "flex flex-row items-start gap-2.5 px-3 py-2.5 text-sm leading-relaxed",
        className,
      )}
      data-tone={tone}
      role={tone === "error" ? "alert" : undefined}
      {...props}
    >
      <Icon
        aria-hidden="true"
        className={cn("mt-0.5 size-4 shrink-0", ICON_COLOR[tone])}
      />
      <div className="min-w-0 flex-1 text-pretty">{children}</div>
    </div>
  );
}

/**
 * Rows inside a form's card: what `PageRows` is on a page, on the inset surface, with the same
 * dividers that stop short of the rows' edges.
 */
export function InsetRows({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        surface.inset,
        "flex flex-col p-1",
        "[&_[data-slot=separator][data-orientation=horizontal]]:mx-3 [&_[data-slot=separator][data-orientation=horizontal]]:w-auto [&_[data-slot=separator][data-orientation=horizontal]]:bg-hairline",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * A read that failed, where the page's content would be: the page-level notice's card, icon and
 * Try again.
 *
 * Drawn here and not with `InlineNotice` because only the sentence is the alert. A screen reader is
 * told what failed, and the button beside it is found as a button, not read out as part of the
 * failure.
 */
export function ReadFailure({
  children,
  className,
  onRetry,
  retrying = false,
}: {
  children: React.ReactNode;
  className?: string;
  onRetry: () => void;
  retrying?: boolean;
}) {
  return (
    <div
      className={cn(
        surface.card,
        "flex flex-row items-start gap-3 p-4 text-sm",
        className,
      )}
      data-slot="inline-notice"
      data-tone="error"
    >
      <IconAlertTriangle
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-destructive"
      />
      <p className="min-w-0 flex-1 text-pretty leading-relaxed" role="alert">
        {children}
      </p>
      <Button
        aria-busy={retrying}
        className="shrink-0"
        disabled={retrying}
        onClick={onRetry}
        size="sm"
        variant="secondary"
      >
        <IconRefresh className={retrying ? "animate-spin" : undefined} />
        Try again
      </Button>
    </div>
  );
}
