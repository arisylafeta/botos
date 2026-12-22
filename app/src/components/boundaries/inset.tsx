import {
  IconAlertTriangle,
  IconCircleCheck,
  IconInfoCircle,
  IconRefresh,
  IconShieldOff,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { PageEmpty } from "@/components/layout/page-shell";
import { surface } from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import { ClientError } from "@/lib/client";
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
        surface.fadeIn,
        "flex flex-row items-center gap-3 p-3 pl-4 text-sm max-sm:flex-wrap",
        className,
      )}
      data-slot="inline-notice"
      data-tone="error"
    >
      <IconAlertTriangle
        aria-hidden="true"
        className="size-4 shrink-0 self-start mt-2 text-destructive"
        stroke={1.75}
      />
      <p
        className="min-w-0 flex-1 text-pretty py-1.5 leading-relaxed"
        role="alert"
      >
        {children}
      </p>
      <Button
        aria-busy={retrying}
        className="shrink-0 max-sm:ml-7"
        disabled={retrying}
        onClick={onRetry}
        size="sm"
        variant="secondary"
      >
        <IconRefresh
          className={
            retrying ? "animate-spin motion-reduce:animate-none" : undefined
          }
        />
        Try again
      </Button>
    </div>
  );
}

/**
 * Is this the answer of a deployment that has no boundary at all, rather than a read that broke?
 *
 * The boundary is part of Bot computers: the server mounts both or neither. With computers off the
 * policy route is not there, so the read is a 404 however often it is tried.
 */
export function boundariesNotSetUp(error: unknown): boolean {
  return error instanceof ClientError && error.status === 404;
}

/**
 * Boundaries in a deployment that has none to show, because Bot computers are off. A state of its
 * own, with the one way forward, in place of a failure and a Try again that can never succeed.
 */
export function BoundariesNotSetUp() {
  return (
    <PageEmpty
      action={
        <Button
          render={(props) => <Link {...props} to="/settings/computer" />}
          size="sm"
          variant="secondary"
        >
          Open Computers
        </Button>
      }
      icon={IconShieldOff}
      title="Boundaries need Bot computers"
    >
      Bot computers are off in this deployment, so there are no rules to check.
      Turn computers on, then add your first rule here.
    </PageEmpty>
  );
}
