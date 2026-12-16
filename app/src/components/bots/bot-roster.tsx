import { IconBolt } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  attentionSummary,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import {
  auraStyle,
  BotEmpty,
  InlineError,
  LIQUID_CARD,
  LIQUID_FOCUS,
  Pill,
  Sheen,
  useDelayed,
  useSheen,
} from "@/components/bots/liquid";
import { PageSection } from "@/components/layout/page-shell";
import { Loading, ShimmerBar } from "@/components/liquid";
import { NeedsYouBoard } from "@/components/needs-you/board";
import { DoneTasks, useNeedsYou } from "@/components/needs-you/needs-you";
import { Button } from "@/components/ui/button";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { groupRoster } from "@/lib/agents/roster";
import { shownSubtitle } from "@/lib/agents/subtitle";
import {
  type BotAttention,
  botAttentionQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { orbPalette } from "@/lib/orb-palette";
import { cn } from "@/lib/utils";

/**
 * Every Bot the person can reach, in the one place they are listed: what needs the person first,
 * then pinned, then their own, then the ones shared with them, and the ones they hid folded away at
 * the end.
 *
 * Needs you is where the sidebar's badge leads, so it holds everything behind that number in one
 * card: the Bots with a question, an approval or a stalled hand-off (answered on the Bot's page),
 * the tasks started from check-ins, and what every Bot's check-ins found, each row naming its Bot.
 *
 * This replaces three screens (Bots, Agents and Team Bots) that listed the same Bots three ways.
 */
export function BotRoster() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const agents = useQuery(agentListQueryOptions());
  const hidden = useQuery(agentListQueryOptions(true));
  const attention = useQuery(botAttentionQueryOptions());
  const list = useNeedsYou();
  const byId = new Map((attention.data ?? []).map((bot) => [bot.agentId, bot]));

  if (agents.isPending)
    return (
      <PageSection>
        <RosterShimmer />
      </PageSection>
    );
  // Only when nothing ever loaded: a failed background refetch keeps the roster it had.
  if (agents.data === undefined) {
    return (
      <InlineError
        onRetry={() => void agents.refetch()}
        retrying={agents.isFetching}
      >
        Couldn't load your Bots.
      </InlineError>
    );
  }
  // Every Bot stays in its own section; what it waits on is on the board above, by name.
  const { pinned, yours, shared } = groupRoster(agents.data);
  const available = pinned.length + yours.length + shared.length;
  const hiddenCount = hidden.data?.length ?? 0;
  return (
    <>
      {/*
       * What waits on the person, each thing under the Bot it came from and decided where it is.
       * A Bot waiting on them stays in its own section below too, with its badge.
       */}
      <NeedsYouBoard />
      {/*
       * AVAILABLE BOTS FIRST, AND ONLY SECTIONS WITH BOTS IN THEM. An empty Yours used to sit above
       * the assistant OpenBot includes, so the first thing a new person read was "No Bots yet" over
       * a Bot they could talk to. The way to make one is a sentence after them instead, beside the
       * page's own New Bot.
       */}
      {pinned.length ? (
        <PageSection title="Pinned">
          <RosterRows agents={pinned} byId={byId} />
        </PageSection>
      ) : null}
      {yours.length ? (
        <PageSection title="Yours">
          <RosterRows agents={yours} byId={byId} />
        </PageSection>
      ) : null}
      {shared.length ? (
        <PageSection
          title={personal ? "Included with OpenBot" : "Shared with you"}
        >
          <RosterRows agents={shared} byId={byId} />
        </PageSection>
      ) : null}
      {available === 0 ? (
        // Waits for the hidden list, so it never says "No Bots yet" to someone who hid theirs.
        hidden.isPending ? null : (
          <PageSection>
            <BotEmpty
              icon={IconBolt}
              title={hiddenCount ? "No Bots on your list" : "No Bots yet"}
            >
              {hiddenCount
                ? "The Bots you hid are below. Create one for a specific job with New Bot."
                : "A Bot does one job for you. Create the first with New Bot."}
            </BotEmpty>
          </PageSection>
        )
      ) : null}
      <DoneTasks done={list.done} />
      {hidden.data?.length ? (
        <HiddenSection agents={hidden.data} byId={byId} personal={personal} />
      ) : null}
    </>
  );
}

/**
 * The Bots this person hid, folded until asked for: a way back for somebody who hid something, not
 * a fourth list everybody reads past. A Bot's page is where Unhide lives. The personal edition has
 * nobody else with a list, so it doesn't say only theirs changed.
 */
function HiddenSection({
  agents,
  byId,
  personal,
}: {
  agents: AgentProfile[];
  byId: Map<string, BotAttention>;
  personal: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <PageSection
      action={
        <Button onClick={() => setOpen(!open)} size="sm" variant="ghost">
          {open ? "Hide" : "Show"}
        </Button>
      }
      description={`${agents.length} ${agents.length === 1 ? "Bot" : "Bots"} you hid.${personal ? "" : " Only your list changes."}`}
      title="Hidden"
    >
      {open ? <RosterRows agents={agents} byId={byId} /> : null}
    </PageSection>
  );
}

function RosterRows({
  agents,
  byId,
}: {
  agents: AgentProfile[];
  byId: Map<string, BotAttention>;
}) {
  return (
    <ul className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
      {agents.map((agent) => (
        <li className="min-w-0" key={agent.id}>
          <BotTile agent={agent} state={byId.get(agent.id)} />
        </li>
      ))}
    </ul>
  );
}

/**
 * One Bot, opening its page: a tile of glass holding the Bot's orb, with the orb's own colours
 * washed into its corner, so a roster reads as its Bots and not as a table. The count is
 * everything from it that waits on the person, its check-in items and tasks included, so a Bot
 * whose items are listed under Needs you still says so wherever it sits.
 *
 * The glass is CSS (a roster can be long, and the kit's canvas glass is for a few controls): a
 * translucent fill under a bright rim, a light that follows the pointer, and a press that gives.
 */
function BotTile({
  agent,
  state,
}: {
  agent: AgentProfile;
  state: BotAttention | undefined;
}) {
  const summary = state ? attentionSummary(state) : "";
  const waiting = state ? waitingOnYou(state) : 0;
  const sheen = useSheen<HTMLAnchorElement>();
  return (
    <Link
      className={cn(
        LIQUID_CARD,
        LIQUID_FOCUS,
        "group/sheen relative isolate flex h-full min-h-32 flex-col overflow-hidden p-4 transition-[scale] duration-fast ease-out active:scale-[0.975] active:duration-instant motion-reduce:scale-100!",
      )}
      params={{ agentId: agent.id }}
      to="/bots/$agentId"
      {...sheen}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] opacity-90 transition-opacity duration-base ease-out group-hover/sheen:opacity-100 dark:opacity-60"
        style={auraStyle(orbPalette(agent.avatarSeed))}
      />
      <Sheen className="-z-10" />
      <span className="flex items-start justify-between gap-2">
        <AbstractAvatar name={agent.name} seed={agent.avatarSeed} size={32} />
        <span className="flex min-h-5 items-center gap-1.5">
          {state?.paused ? <Pill>Paused</Pill> : null}
          {waiting > 0 ? (
            <Pill aria-label={`${waiting} waiting on you`} tone="primary">
              {waiting}
            </Pill>
          ) : null}
        </span>
      </span>
      <span className="mt-auto block min-w-0 pt-4">
        <span
          className="block truncate font-medium text-sm tracking-[-0.01em]"
          title={agent.name}
        >
          {agent.name}
        </span>
        <span className="mt-0.5 line-clamp-2 block min-h-8 text-pretty text-muted-foreground text-xs leading-4 max-sm:text-[0.8125rem]">
          {summary || shownSubtitle(agent.title)}
        </span>
      </span>
    </Link>
  );
}

/** The roster before it has loaded: the same tiles, at their size. */
function RosterShimmer() {
  const shown = useDelayed();
  return (
    <Loading label="Loading your Bots">
      <div
        aria-hidden
        className={cn(
          "mt-3 grid grid-cols-2 gap-3 transition-opacity duration-fast sm:grid-cols-3",
          shown ? "opacity-100" : "opacity-0",
        )}
      >
        {Array.from({ length: 6 }, (_, index) => (
          <div
            className={cn(LIQUID_CARD, "flex min-h-32 flex-col p-4")}
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
            key={index}
          >
            <ShimmerBar h={32} round w={32} />
            <div className="mt-auto flex flex-col gap-2 pt-4">
              <ShimmerBar h={12} w={index % 2 ? 72 : 96} />
              <ShimmerBar className="max-w-full" h={10} w={132} />
            </div>
          </div>
        ))}
      </div>
    </Loading>
  );
}
