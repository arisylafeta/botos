import { IconBell, IconMessage, IconPlayerPause } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { ChoiceSelect } from "@/components/bots/choice-select";
import {
  BotCard,
  BotRows,
  InlineError,
  LIQUID_CARD,
  RowsShimmer,
  useDelayed,
} from "@/components/bots/liquid";
import { PageSection } from "@/components/layout/page-shell";
import {
  GlassSwitch,
  Loading,
  PrimaryButton,
  ShimmerBar,
} from "@/components/liquid";
import { BotNeedsYou } from "@/components/needs-you/board";
import { DoneTasks, useNeedsYou } from "@/components/needs-you/needs-you";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
import {
  setBotNotifyMutationOptions,
  setBotPausedMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import {
  type BotNotify,
  botLifecycleQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import {
  requestNotificationPermission,
  useNotificationPermission,
} from "@/lib/notifications/permission";
import { orbPalette } from "@/lib/orb-palette";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { BotActivityGlance, BotActivityRow } from "./activity";
import { BotPausedBanner } from "./pause-banner";

const NOTIFY_LABEL: Record<BotNotify, string> = {
  all: "Everything",
  needs_input: "Only when it needs me",
  none: "Nothing (badges only)",
};

/**
 * A Bot's own page: what it needs from you, its state for you, what it is doing, the tasks you marked
 * done this week, its settings, and what can be done to it.
 */
export function BotProfile({
  agent,
  settings,
  manage,
}: {
  agent: AgentProfile;
  /** The "Settings for this Bot" card. */
  settings?: React.ReactNode;
  /** Pin, hide, duplicate, reset, delete. */
  manage?: React.ReactNode;
}) {
  const lifecycle = useQuery(botLifecycleQueryOptions(agent.id));
  const { done } = useNeedsYou(agent.id);
  const pause = useMutation(setBotPausedMutationOptions(queryClient));
  const notify = useMutation(setBotNotifyMutationOptions(queryClient));
  // The browser's answer, shared with the prompt a conversation offers, so a yes there shows here.
  const permission = useNotificationPermission();

  return (
    <>
      <BotHero agent={agent} />
      <BotPausedBanner agentId={agent.id} />

      {/* Its questions and approvals, its tasks, and what its check-ins found, in one card. */}
      <BotNeedsYou agentId={agent.id} />

      <PageSection title="For you">
        {/* Whether this Bot's Shared-app calls are being refused right now, with the button that
            asks an administrator. About its present reach, so it lives here, not only where
            publishing happens. */}
        {agent.canManage ? (
          <SharedAppNotice botId={agent.id} reason="publish" />
        ) : null}
        {lifecycle.isPending ? (
          <RowsShimmer label="Loading this Bot's settings" rows={3} />
        ) : lifecycle.error ? (
          <InlineError
            onRetry={() => void lifecycle.refetch()}
            retrying={lifecycle.isFetching}
          >
            Couldn't load this Bot's settings.
          </InlineError>
        ) : (
          <BotRows>
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconPlayerPause />
              </ItemMedia>
              <ItemContent>
                {/* On means working, the way a responsibility's Active switch reads: titled "Paused",
                    the row showed the word "Paused" beside a switch that was off for a running Bot. */}
                <ItemTitle>Active</ItemTitle>
                <ItemDescription>
                  {lifecycle.data.paused
                    ? "Paused. Nothing runs for you until you turn it back on."
                    : "Works on its goals, routines, hand-offs and follow-ups for you."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <GlassSwitch
                  aria-busy={pause.isPending || undefined}
                  aria-label="Active"
                  checked={!lifecycle.data.paused}
                  onCheckedChange={(active) =>
                    pause.mutate({ agentId: agent.id, paused: !active })
                  }
                  readOnly={pause.isPending}
                />
              </ItemActions>
            </Item>
            <Separator />
            <Item size="sm">
              <ItemMedia variant="icon">
                <IconBell />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Notifications</ItemTitle>
                {/* The choice itself is on the select; the row says what it never changes. */}
                <ItemDescription>Sidebar badges always show.</ItemDescription>
              </ItemContent>
              <ItemActions>
                <ChoiceSelect
                  aria-label="Notifications"
                  disabled={notify.isPending}
                  onValueChange={(next) =>
                    notify.mutate({ agentId: agent.id, notify: next })
                  }
                  options={NOTIFY_LABEL}
                  value={lifecycle.data.notify}
                />
              </ItemActions>
            </Item>
            {permission === "default" ? (
              <>
                <Separator />
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconBell />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>Browser notifications</ItemTitle>
                    <ItemDescription>
                      Off in this browser. Turn them on to hear when a Bot needs
                      you.
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      onClick={() => void requestNotificationPermission()}
                      size="sm"
                      variant="outline"
                    >
                      Turn on
                    </Button>
                  </ItemActions>
                </Item>
              </>
            ) : null}
            <BotActivityRow agentId={agent.id} />
          </BotRows>
        )}
      </PageSection>

      <BotActivityGlance agentId={agent.id} />
      <DoneTasks done={done} />
      {settings}
      {manage}
    </>
  );
}

/** The top of a Bot's page: its orb, what it is for and what it does. */
export function BotProfileHeader({
  agent,
}: {
  agent: Pick<
    AgentProfile,
    "name" | "title" | "roleDescription" | "avatarSeed"
  >;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-4">
      <AbstractAvatar name={agent.name} seed={agent.avatarSeed} size={56} />
      <div className="min-w-0">
        {/* Up to three lines, so a phone shows the whole of a subtitle like the starter's. */}
        {agent.title && (
          <p className="line-clamp-3 text-pretty font-medium tracking-[-0.01em]">
            {shownSubtitle(agent.title)}
          </p>
        )}
        <p className="mt-0.5 line-clamp-2 text-pretty text-foreground/70 text-sm leading-relaxed">
          {agent.roleDescription}
        </p>
      </div>
    </div>
  );
}

/**
 * Who this Bot is: its orb, what it is for, and the page's one bold action, on a glass card with
 * the Bot's own colours washed behind it, so each Bot's page opens in its own light. The washes
 * stay inside the card's own outline (outside it they read as a glowing border) and are
 * gradients, not blurs.
 *
 * The card is the foundation's CSS glass, not the kit's `GlassCard`. Measured (round 3): a canvas
 * pane this size takes the page's picture again whenever the page under it changes, and flipping
 * Active cost long tasks of 430 to 800ms on the software renderer against 66 to 210ms without it.
 * The controls on it (Message, the switches, Notifications) are CSS glass too: the shared
 * primitives, never the kit's canvas.
 */
function BotHero({ agent }: { agent: AgentProfile }) {
  const colors = orbPalette(agent.avatarSeed);
  return (
    <div className="relative isolate">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 rounded-[22px] opacity-80 dark:opacity-50"
        style={{
          background: [
            `radial-gradient(42% 120% at 8% 50%, color-mix(in oklch, ${colors.c2} 46%, transparent), transparent 72%)`,
            `radial-gradient(38% 110% at 46% 0%, color-mix(in oklch, ${colors.c4} 34%, transparent), transparent 70%)`,
            `radial-gradient(44% 120% at 94% 70%, color-mix(in oklch, ${colors.c1} 38%, transparent), transparent 72%)`,
          ].join(", "),
        }}
      />
      <div
        className={cn(
          LIQUID_CARD,
          "liquid-sheen flex flex-col gap-4 rounded-[22px] p-4 sm:flex-row sm:items-center sm:p-5",
        )}
      >
        <BotProfileHeader agent={agent} />
        {/* The page's one bold action: talking to the Bot is what most visits are for. */}
        <PrimaryButton
          asChild
          className="shrink-0 font-medium max-sm:w-full"
          icon={<IconMessage />}
          iconPosition="start"
          size="md"
        >
          {/* A link, said as one: the button underneath would call an anchor a button. */}
          <Link role="link" search={{ agent: agent.id }} to="/channel/new">
            Message
          </Link>
        </PrimaryButton>
      </div>
    </div>
  );
}

/** The profile before the Bot has loaded: the hero's box and the first card, at their sizes. */
export function BotProfileShimmer() {
  const shown = useDelayed();
  return (
    <Loading label="Loading this Bot">
      <div
        aria-hidden
        className={cn(
          "transition-opacity duration-150",
          shown ? "opacity-100" : "opacity-0",
        )}
      >
        <BotCard className="flex items-center gap-4 rounded-[22px]">
          <ShimmerBar h={56} round w={56} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <ShimmerBar h={14} w={168} />
            <ShimmerBar className="max-w-[70%]" h={11} w={320} />
          </div>
        </BotCard>
        <div className="mt-12">
          <ShimmerBar h={14} w={72} />
        </div>
      </div>
      <RowsShimmer label="Loading this Bot's settings" rows={3} />
    </Loading>
  );
}
