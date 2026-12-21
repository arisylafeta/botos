import { IconBolt, IconChevronRight } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  attentionSummary,
  useStoppedTasks,
  waitingOnYou,
} from "@/components/bot-profile/attention";
import { BotEmpty, InlineError, useDelayed } from "@/components/bots/liquid";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Loading, Pill, ShimmerBar } from "@/components/liquid";
import { NeedsYouBoard } from "@/components/needs-you/board";
import { DoneTasks, useNeedsYou } from "@/components/needs-you/needs-you";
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
       * a Bot they could talk to. The way to make one is the page's own New Bot, in its header.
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
          title={personal ? "Included with Supabots" : "Shared with you"}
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
    <PageRows>
      {agents.map((agent, index) => (
        <Fragment key={agent.id}>
          {index > 0 ? <Separator /> : null}
          <BotRow agent={agent} state={byId.get(agent.id)} />
        </Fragment>
      ))}
    </PageRows>
  );
}

/**
 * One Bot, opening its page: a Settings row with its free-floating orb, its name over one line of
 * what it does (or what from it waits on the person), and its badges at the end. The count is
 * everything from it that waits on the person, its check-in items and tasks included, so a Bot
 * whose items are listed under Needs you still says so wherever it sits.
 */
function BotRow({
  agent,
  state,
}: {
  agent: AgentProfile;
  state: BotAttention | undefined;
}) {
  const stopped = useStoppedTasks();
  // Paused is its own pill on the row, so the summary leaves it out.
  const summary = state ? attentionSummary(state, stopped(agent.id)) : "";
  const waiting = state ? waitingOnYou(state) : 0;
  const line = summary || shownSubtitle(agent.title);
  return (
    <Item
      className="flex-nowrap"
      render={<Link params={{ agentId: agent.id }} to="/bots/$agentId" />}
      size="sm"
    >
      <ItemMedia>
        <AbstractAvatar name={agent.name} seed={agent.avatarSeed} size={32} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full" title={agent.name}>
          <span className="truncate">{agent.name}</span>
        </ItemTitle>
        {line ? (
          <ItemDescription className="line-clamp-1" title={line}>
            {line}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="shrink-0 gap-1.5">
        {state?.paused ? <Pill>Paused</Pill> : null}
        {waiting > 0 ? (
          <Pill aria-label={`${waiting} waiting on you`} tone="solid">
            {waiting}
          </Pill>
        ) : null}
        <IconChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      </ItemActions>
    </Item>
  );
}

/** The roster before it has loaded: the same rows, at their height. */
function RosterShimmer() {
  const shown = useDelayed();
  return (
    <Loading label="Loading your Bots">
      <div
        aria-hidden
        className={cn(
          "transition-opacity duration-fast",
          shown ? "opacity-100" : "opacity-0",
        )}
      >
        <PageRows>
          {Array.from({ length: 4 }, (_, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
            <Fragment key={index}>
              {index > 0 ? <Separator /> : null}
              <div className="flex min-h-[52px] items-center gap-3 px-3 py-2.5">
                <ShimmerBar h={32} round w={32} />
                <div className="flex min-w-0 flex-col gap-2">
                  <ShimmerBar h={12} w={index % 2 ? 72 : 96} />
                  <ShimmerBar className="max-w-full" h={10} w={160} />
                </div>
              </div>
            </Fragment>
          ))}
        </PageRows>
      </div>
    </Loading>
  );
}
