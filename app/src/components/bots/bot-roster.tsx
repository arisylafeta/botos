import { IconBolt, IconChevronRight } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  attentionSummary,
  useStoppedTasks,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import { BotEmpty, InlineError, useDelayed } from "@/components/bots/liquid";
import {
  WorkspaceCard,
  WorkspaceGrid,
  WorkspaceSection,
  workspaceCardClasses,
} from "@/components/layout/workspace-shell";
import { Loading, Pill, ShimmerBar } from "@/components/liquid";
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
  const byId = new Map((attention.data ?? []).map((bot) => [bot.botId, bot]));

  if (agents.isPending)
    return (
      <WorkspaceSection>
        <RosterShimmer />
      </WorkspaceSection>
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
       * a Bot they could talk to. The way to make one is the page's own New Bot, in its header.
       */}
      {pinned.length ? (
        <WorkspaceSection count={pinned.length} title="Pinned">
          <RosterRows agents={pinned} byId={byId} />
        </WorkspaceSection>
      ) : null}
      {yours.length ? (
        <WorkspaceSection count={yours.length} title="Yours">
          <RosterRows agents={yours} byId={byId} />
        </WorkspaceSection>
      ) : null}
      {shared.length ? (
        <WorkspaceSection
          count={shared.length}
          title={personal ? "Included with OpenBot" : "Shared with you"}
        >
          <RosterRows agents={shared} byId={byId} />
        </WorkspaceSection>
      ) : null}
      {available === 0 ? (
        // Waits for the hidden list, so it never says "No Bots yet" to someone who hid theirs.
        hidden.isPending ? null : (
          <WorkspaceSection>
            <BotEmpty
              icon={IconBolt}
              title={hiddenCount ? "No Bots on your list" : "No Bots yet"}
            >
              {hiddenCount
                ? "The Bots you hid are below. Create one for a specific job with New Bot."
                : "A Bot does one job for you. Create the first with New Bot."}
            </BotEmpty>
          </WorkspaceSection>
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
    <WorkspaceSection
      action={
        // Short on screen; to a screen reader it says which list it opens, beside Done's own Show.
        <Button
          aria-expanded={open}
          aria-label={open ? "Hide hidden Bots" : "Show hidden Bots"}
          onClick={() => setOpen(!open)}
          size="sm"
          variant="ghost"
        >
          {open ? "Hide" : "Show"}
        </Button>
      }
      description={`${agents.length} ${agents.length === 1 ? "Bot" : "Bots"} you hid.${personal ? "" : " Only your list changes."}`}
      count={agents.length}
      title="Hidden"
    >
      {open ? <RosterRows agents={agents} byId={byId} /> : null}
    </WorkspaceSection>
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
    <WorkspaceGrid as="ul">
      {agents.map((agent) => (
        <li className="min-w-0" key={agent.id}>
          <BotTile agent={agent} state={byId.get(agent.id)} />
        </li>
      ))}
    </WorkspaceGrid>
  );
}

/**
 * One Bot, opening its page: its free-floating orb, its name, two lines of what it does (or what
 * from it waits on the person), and its badges in the corner. The count is everything from it that
 * waits on the person, its check-in items and tasks included, so a Bot whose items are listed under
 * Needs you still says so wherever it sits.
 */
function BotTile({
  agent,
  state,
}: {
  agent: AgentProfile;
  state: BotAttention | undefined;
}) {
  const stopped = useStoppedTasks();
  // Paused is its own pill on the tile, so the summary leaves it out.
  const summary = state ? attentionSummary(state, stopped(agent.id)) : "";
  const waiting = state ? waitingOnYou(state) : 0;
  return (
    <Link
      className={workspaceCardClasses({
        className: "flex h-full items-start gap-3",
        interactive: true,
      })}
      params={{ agentId: agent.id }}
      to="/bots/$agentId"
    >
      <span className="flex shrink-0">
        <AbstractAvatar name={agent.name} seed={agent.avatarSeed} size={36} />
      </span>
      <span className="block min-w-0 flex-1 pt-px">
        <span className="flex min-h-5 items-center gap-1.5">
          <span
            className="min-w-0 flex-1 truncate font-semibold text-[14px] leading-5 tracking-[-0.01em]"
            title={agent.name}
          >
            {agent.name}
          </span>
          {state?.paused ? <Pill>Paused</Pill> : null}
          {waiting > 0 ? (
            <Pill aria-label={`${waiting} waiting on you`} tone="solid">
              {waiting}
            </Pill>
          ) : null}
          <IconChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground/60 opacity-0 transition-[opacity,transform] duration-150 ease-out group-hover/card:translate-x-0.5 group-hover/card:opacity-100 motion-reduce:transition-none"
          />
        </span>
        <span className="mt-0.5 line-clamp-2 min-h-8 text-pretty text-[12px] text-muted-foreground leading-4">
          {summary || shownSubtitle(agent.title)}
        </span>
      </span>
    </Link>
  );
}

/** The roster before it has loaded: the same cards, at their size. */
function RosterShimmer() {
  const shown = useDelayed();
  return (
    <Loading label="Loading your Bots">
      <WorkspaceGrid
        aria-hidden
        className={cn(
          "transition-opacity duration-fast",
          shown ? "opacity-100" : "opacity-0",
        )}
      >
        {Array.from({ length: 6 }, (_, index) => (
          <WorkspaceCard
            className="flex items-start gap-3"
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
            key={index}
          >
            <ShimmerBar h={36} round w={36} />
            <div className="flex min-w-0 flex-col gap-2 pt-1">
              <ShimmerBar h={12} w={index % 2 ? 72 : 96} />
              <ShimmerBar className="max-w-full" h={10} w={132} />
            </div>
          </WorkspaceCard>
        ))}
      </WorkspaceGrid>
    </Loading>
  );
}
