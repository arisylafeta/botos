import { IconBell, IconMessage, IconPlayerPause } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  BotCard,
  BotRows,
  InlineError,
  PrimaryAction,
  RowsShimmer,
  useDelayed,
} from "@/components/bots/liquid";
import { PageSection } from "@/components/layout/page-shell";
import { Loading, ShimmerBar } from "@/components/liquid";
import { GlassCard } from "@/components/liquid-glass";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useGlassTheme } from "@/hooks/use-glass-theme";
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
                <Switch
                  aria-label="Active"
                  checked={!lifecycle.data.paused}
                  disabled={pause.isPending}
                  onCheckedChange={(active) =>
                    pause.mutate({ agentId: agent.id, paused: !active })
                  }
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
                <ItemDescription>
                  {NOTIFY_LABEL[lifecycle.data.notify]}. Sidebar badges always
                  show.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Select
                  disabled={notify.isPending}
                  // The label map, so the closed trigger says "Everything" rather than the raw value.
                  items={NOTIFY_LABEL}
                  onValueChange={(next) => {
                    if (next === lifecycle.data.notify) return;
                    notify.mutate({
                      agentId: agent.id,
                      notify: next as BotNotify,
                    });
                  }}
                  value={lifecycle.data.notify}
                >
                  <SelectTrigger aria-label="Notifications">
                    <SelectValue />
                  </SelectTrigger>
                  {/* Below the control and level with its right edge, as wide as the longest label.
                      Laid over the trigger at its width, "Only when it needs me" was cut off and the
                      list ran past the card's edge. */}
                  <SelectContent
                    align="end"
                    alignItemWithTrigger={false}
                    className="w-max min-w-(--anchor-width)"
                  >
                    {(Object.keys(NOTIFY_LABEL) as BotNotify[]).map((value) => (
                      <SelectItem key={value} value={value}>
                        {NOTIFY_LABEL[value]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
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

/**
 * Who this Bot is, on the one real pane of glass on the page: its orb, what it is for, and the
 * page's one bold action. The glass has something to bend because the Bot's own colours are washed
 * behind it, so each Bot's page opens in its own light. The washes stay inside the card's own
 * outline (outside it they read as a glowing border) and are gradients, not blurs.
 */
function BotHero({ agent }: { agent: AgentProfile }) {
  const theme = useGlassTheme();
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
      <GlassCard
        // A canvas reads the theme when it mounts.
        key={theme}
        blur={6}
        className="flex flex-col gap-4 rounded-[22px] p-4 sm:flex-row sm:items-center sm:p-5"
        tint={theme === "dark" ? 0.5 : 0.62}
      >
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
        {/* The page's one bold action: talking to the Bot is what most visits are for. */}
        <PrimaryAction
          asChild
          className="max-sm:w-full"
          icon={<IconMessage />}
          iconPosition="start"
          size="md"
        >
          <Link search={{ agent: agent.id }} to="/channel/new">
            Message
          </Link>
        </PrimaryAction>
      </GlassCard>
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
