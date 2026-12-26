import { desc, sql } from "drizzle-orm";
import type { AgentActor } from "../agents/profile-types";
import {
  agents,
  channelAgents,
  channelMemberships,
  channels,
} from "../db/schema";

const MAX_CHANNEL_NAME_CODE_POINTS = 120;

/** Narrow channel lookup seam for headless automation turns (breaks channels/routes coupling). */
export interface ChannelLookupPort {
  findDirectChannel(
    ownerUserId: string,
    botId: string,
  ): Promise<{ id: string; threadId: string } | null>;
  getChannel?(
    actor: AgentActor,
    channelId: string,
  ): Promise<{ id: string; threadId: string } | null>;
}

/** Narrow channel activity + busy-dot seam structurally satisfied by `ChannelStore`. */
export interface ChannelActivityPort {
  get?(
    actor: AgentActor,
    channelId: string,
  ): Promise<{ id: string; threadId: string } | null>;
  recordActivity(
    actor: AgentActor,
    channelId: string,
    activity: { text: string; agentId: string | null; at: Date },
    options?: { id?: string },
  ): Promise<unknown>;
  signalBusy(threadId: string, busy: boolean): Promise<unknown>;
}

/** Narrow structural channel creation seam for started proactive tasks. */
export interface ChannelCreatePort<TTransaction = unknown> {
  create(
    actor: AgentActor,
    agentIds: string[],
    transaction?: TTransaction,
  ): Promise<{ id: string }>;
}

const PINNED_RANK = sql`case when ${channelMemberships.pinnedAt} is not null then 1 else 0 end`;
const RECENCY = sql`coalesce(${channels.lastMessageAt}, ${channels.createdAt})`;

/** Roster sort order shared by channel queries (requires joining `channelMemberships`). */
export const ROSTER_ORDER = [
  sql`${PINNED_RANK} desc`,
  sql`${RECENCY} desc`,
  desc(channels.id),
];

/** Derived live conversation name from member Bots' current names (or package name). */
export const conversationName = sql<string>`case when ${channels.packageId} is null then coalesce((
  select case when char_length(named.joined) <= ${MAX_CHANNEL_NAME_CODE_POINTS}::int then named.joined
    else left(named.joined, ${MAX_CHANNEL_NAME_CODE_POINTS - 1}::int) || '…' end
  from (
    select string_agg(${agents.name}, ', ' order by
      nullif(strpos(', ' || ${channels.name} || ', ', ', ' || ${agents.name} || ', '), 0) nulls last,
      ${channelAgents.agentId}) as joined
    from ${channelAgents}
    inner join ${agents} on ${agents.id} = ${channelAgents.agentId}
    where ${channelAgents.channelId} = ${channels.id}
  ) named
  where named.joined is not null
), ${channels.name}) else ${channels.name} end`;

/** Chosen title falling back to generated conversation summary. */
export const conversationCalled = sql<
  string | null
>`coalesce(${channels.title}, ${channels.summary})`;
