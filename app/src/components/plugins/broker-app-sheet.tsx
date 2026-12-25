import { IconArrowUpRight, IconKey, IconPlug } from "@tabler/icons-react";
import { Link, type LinkOptions } from "@tanstack/react-router";
import { AppIcon } from "@/components/connections/app-icon";
import {
  InlineNotice,
  StatusPill,
} from "@/components/connections/liquid-parts";
import { Pill, ShimmerBar } from "@/components/liquid";
import {
  BreadthNote,
  CoverageNote,
  KeyNeededNote,
} from "@/components/plugins/broker-directory";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { type DirectoryApp, directorySlug } from "@/lib/apps/queries";
import {
  type DirectoryAppState,
  directoryConnect,
} from "@/lib/plugins/directory-state";
import {
  consentBreadth,
  coverageWarning,
  keyNeededLine,
} from "@/lib/plugins/enablement-notes";

export interface BrokerAppSheetProps {
  entry: DirectoryApp | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: DirectoryAppState | null;
  personal: boolean;
  isAdding: boolean;
  isSigningIn: boolean;
  error: string | null;
  blockedUrl: string | null;
  onAdd: (entry: DirectoryApp) => void;
  onConnect: (entry: DirectoryApp, serverId: string) => void;
  connectLink: LinkOptions | null;
  manageLink: LinkOptions | null;
}

/**
 * 2nd-layer detail sheet for a directory app.
 *
 * Keeps the card grid scannable by moving the full description, category tags, key requirement,
 * coverage warning, and consent-breadth notes into a responsive slide-over (right on desktop,
 * bottom on mobile) with the complete Add -> Sign in / Configure flow.
 */
export function BrokerAppSheet({
  entry,
  open,
  onOpenChange,
  state,
  personal,
  isAdding,
  isSigningIn,
  error,
  blockedUrl,
  onAdd,
  onConnect,
  connectLink,
  manageLink,
}: BrokerAppSheetProps) {
  const isMobile = useIsMobile();

  if (!entry || !state) {
    return (
      <Sheet onOpenChange={onOpenChange} open={false}>
        <SheetContent side={isMobile ? "bottom" : "right"} />
      </Sheet>
    );
  }

  const how = directoryConnect(entry);
  const categories = (entry.categories ?? [])
    .map((c) => c.trim())
    .filter(Boolean);
  const hasNotes =
    keyNeededLine(entry) !== null ||
    (entry.appId === null &&
      (coverageWarning(entry) !== null || consentBreadth(entry) !== null));

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="flex flex-col gap-0 p-0 sm:max-w-md"
        side={isMobile ? "bottom" : "right"}
      >
        <SheetHeader className="border-hairline border-b pr-12">
          <div className="flex items-start gap-3">
            <AppIcon
              appKey={directorySlug(entry.id) ?? undefined}
              logo={entry.logo}
              name={entry.title}
              size="lg"
            />
            <div className="min-w-0 flex-1">
              <SheetTitle className="truncate">{entry.title}</SheetTitle>
              <SheetDescription className="mt-1 flex flex-wrap items-center gap-1.5">
                <SheetStateBadge personal={personal} state={state} />
                <span className="text-muted-foreground text-xs tabular-nums">
                  {entry.actionCount}{" "}
                  {entry.actionCount === 1 ? "action" : "actions"}
                </span>
                <span aria-hidden="true" className="text-muted-foreground/40">
                  ·
                </span>
                <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
                  {how === "key" ? (
                    <>
                      <IconKey aria-hidden="true" className="size-3" />
                      API key
                    </>
                  ) : how === "none" ? (
                    <>
                      <IconPlug aria-hidden="true" className="size-3" />
                      No sign-in
                    </>
                  ) : (
                    "Sign-in"
                  )}
                </span>
              </SheetDescription>
            </div>
          </div>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {error ? (
            <InlineNotice className="break-words" quiet>
              {error}
            </InlineNotice>
          ) : null}

          {entry.summary ? (
            <p className="text-pretty text-foreground/90 text-sm leading-relaxed">
              {entry.summary}
            </p>
          ) : null}

          {categories.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <p className="font-medium text-muted-foreground text-xs">
                Categories
              </p>
              <div className="flex flex-wrap gap-1.5">
                {categories.map((category) => (
                  <Pill key={category}>{category}</Pill>
                ))}
              </div>
            </div>
          ) : null}

          {hasNotes ? (
            <div className="liquid-inset flex flex-col gap-2 rounded-[var(--radius-lg)] p-3">
              <KeyNeededNote app={entry} />
              {entry.appId === null ? <CoverageNote app={entry} /> : null}
              {entry.appId === null ? <BreadthNote app={entry} /> : null}
            </div>
          ) : null}

          {isSigningIn && blockedUrl ? (
            <InlineNotice quiet tone="warning">
              This browser blocked the tab.{" "}
              <a
                className="liquid-focus rounded-xs underline decoration-foreground/30 underline-offset-2 transition-colors duration-fast ease-out hover:decoration-foreground"
                href={blockedUrl}
                rel="noreferrer"
                target="_blank"
              >
                Open {entry.title}'s sign-in
              </a>
              .
            </InlineNotice>
          ) : isSigningIn ? (
            <InlineNotice quiet tone="info">
              Finish signing in to {entry.title} in the tab that opened.
            </InlineNotice>
          ) : null}
        </div>

        <SheetFooter className="flex-row flex-wrap items-center justify-end gap-2 border-hairline border-t">
          {manageLink &&
          (state.kind === "connected" ||
            state.kind === "added" ||
            state.kind === "not_connected") ? (
            <Button
              render={<Link {...manageLink} />}
              size="sm"
              variant="secondary"
            >
              Open app
              <IconArrowUpRight aria-hidden="true" className="size-3.5" />
            </Button>
          ) : null}

          {state.kind === "loading" ? (
            <ShimmerBar h={32} round w={88} />
          ) : state.kind === "addable" ? (
            <Button
              disabled={isAdding || isSigningIn}
              onClick={() => onAdd(entry)}
              size="sm"
              type="button"
              variant="default"
            >
              {isAdding
                ? "Adding…"
                : personal && how === "sign-in"
                  ? "Add & sign in"
                  : personal && how === "key"
                    ? "Add & configure"
                    : "Add"}
            </Button>
          ) : state.kind === "not_connected" ? (
            connectLink ? (
              <Button
                render={<Link {...connectLink} />}
                size="sm"
                variant="default"
              >
                Configure key
                <IconArrowUpRight aria-hidden="true" className="size-3.5" />
              </Button>
            ) : (
              <Button
                disabled={isSigningIn}
                onClick={() => onConnect(entry, state.serverId)}
                size="sm"
                type="button"
                variant="default"
              >
                {isSigningIn ? `Waiting for ${entry.title}…` : "Sign in"}
              </Button>
            )
          ) : null}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function SheetStateBadge({
  state,
  personal,
}: {
  state: DirectoryAppState;
  personal: boolean;
}) {
  if (state.kind === "connected") {
    return (
      <StatusPill dot tone="success">
        Connected
      </StatusPill>
    );
  }
  if (state.kind === "not_connected") {
    return (
      <StatusPill>
        {personal ? "Not connected" : "Added, not connected"}
      </StatusPill>
    );
  }
  if (state.kind === "added") {
    return <StatusPill>Added</StatusPill>;
  }
  return null;
}
