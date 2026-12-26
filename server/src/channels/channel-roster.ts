import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { AgentActor } from "../agents/profile-types";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  botTasks,
  channelAgents,
  channelMemberships,
  channelMessages,
  channels,
  groupMessages,
  intelligenceChannelMappings,
} from "../db/schema";
import {
  type AgentChannel,
  type ChannelCursor,
  type ChannelPage,
  type ChannelSummary,
  previewFromGroupMessage,
  previewFromParts,
  truncatePreview,
} from "./channel-types";

export const MAX_CHANNEL_NAME_CODE_POINTS = 120;

export const PINNED_RANK = sql`case when ${channelMemberships.pinnedAt} is not null then 1 else 0 end`;
export const RECENCY = sql`coalesce(${channels.lastMessageAt}, ${channels.createdAt})`;
export const ROSTER_ORDER = [
  sql`${PINNED_RANK} desc`,
  sql`${RECENCY} desc`,
  desc(channels.id),
];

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

export function starterOf(channelId: typeof channels.id) {
  return sql<
    string | null
  >`(select ${channelMemberships.userId} from ${channelMemberships} where ${channelMemberships.channelId} = ${channelId} order by ${channelMemberships.createdAt} asc, ${channelMemberships.userId} asc limit 1)`;
}

export const conversationCalled = sql<
  string | null
>`coalesce(${channels.title}, ${channels.summary})`;

export async function fetchChannelById(
  database: Database,
  actor: AgentActor,
  channelId: string,
): Promise<AgentChannel | null> {
  const rows = await database
    .select({
      id: channels.id,
      name: conversationName,
      agentId: channelAgents.agentId,
      threadId: intelligenceChannelMappings.threadId,
      lastMessageAt: channels.lastMessageAt,
      title: channels.title,
      deletedAt: agentProfiles.deletedAt,
    })
    .from(channels)
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, actor.id),
      ),
    )
    .innerJoin(
      intelligenceChannelMappings,
      and(
        eq(intelligenceChannelMappings.channelId, channels.id),
        eq(intelligenceChannelMappings.userId, actor.id),
      ),
    )
    .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, channelAgents.agentId))
    .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
    .orderBy(asc(channelAgents.agentId));

  const first = rows[0];
  if (!first) return null;

  return {
    id: first.id,
    name: first.name,
    agentIds: rows.map((row) => row.agentId),
    threadId: first.threadId,
    active: rows.every((row) => row.deletedAt === null),
    lastMessageAt: first.lastMessageAt,
    ...(first.title !== null ? { title: first.title } : {}),
  };
}

export async function fetchRosterPage(
  database: Database,
  actor: AgentActor,
  options: {
    limit: number;
    cursor: ChannelCursor | undefined;
    match?: SQL;
    encodeCursor: (cursor: ChannelCursor) => string;
    deduplicateDirect?: boolean;
  },
): Promise<ChannelPage> {
  const {
    limit,
    cursor,
    match,
    encodeCursor,
    deduplicateDirect = false,
  } = options;

  const notDuplicateDirect = deduplicateDirect
    ? sql`not (
        (select count(*) from channel_agents ca_self where ca_self.channel_id = ${channels.id}) = 1
        and not exists (select 1 from bot_tasks bt_self where bt_self.channel_id = ${channels.id})
        and exists (
          select 1
          from channels c2
          inner join channel_memberships cm2
            on cm2.channel_id = c2.id
            and cm2.user_id = ${actor.id}
          inner join channel_agents ca2
            on ca2.channel_id = c2.id
          where c2.deleted_at is null
            and c2.id <> ${channels.id}
            and ca2.agent_id = (
              select ca_only.agent_id
              from channel_agents ca_only
              where ca_only.channel_id = ${channels.id}
              limit 1
            )
            and (select count(*) from channel_agents ca_cnt where ca_cnt.channel_id = c2.id) = 1
            and not exists (select 1 from bot_tasks bt2 where bt2.channel_id = c2.id)
            and (
              case when cm2.pinned_at is not null then 1 else 0 end,
              coalesce(c2.last_message_at, c2.created_at),
              c2.id
            ) > (
              ${PINNED_RANK},
              ${RECENCY},
              ${channels.id}
            )
        )
      )`
    : undefined;

  const page = await database
    .select({
      id: channels.id,
      recency: sql<string>`to_char(${RECENCY} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      pinned: sql<boolean>`${channelMemberships.pinnedAt} is not null`,
    })
    .from(channels)
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, actor.id),
      ),
    )
    .where(
      and(
        isNull(channels.deletedAt),
        notDuplicateDirect,
        match,
        cursor
          ? sql`(${PINNED_RANK}, ${RECENCY}, ${channels.id}) < (${cursor.pinned ? 1 : 0}::int, ${cursor.recency}::timestamptz, ${cursor.id})`
          : undefined,
      ),
    )
    .orderBy(...ROSTER_ORDER)
    .limit(limit + 1);

  const wanted = page.slice(0, limit);
  const last = wanted.at(-1);
  const nextCursor =
    page.length > limit && last
      ? encodeCursor({
          pinned: last.pinned,
          recency: last.recency,
          id: last.id,
        })
      : null;

  if (wanted.length === 0) return { channels: [], nextCursor: null };

  const rows = await database
    .select({
      id: channels.id,
      name: conversationName,
      agentId: channelAgents.agentId,
      threadId: intelligenceChannelMappings.threadId,
      deletedAt: agentProfiles.deletedAt,
      channelSummary: conversationCalled,
      opening: channels.opening,
      lastMessage: channels.lastMessage,
      lastMessageAt: channels.lastMessageAt,
      lastMessageAgentId: channels.lastMessageAgentId,
      createdAt: channels.createdAt,
      pinnedAt: channelMemberships.pinnedAt,
      lastReadAt: channelMemberships.lastReadAt,
      canRename: sql<boolean>`${starterOf(channels.id)} = ${actor.id}`,
      task: sql<boolean>`exists (select 1 from ${botTasks} where ${botTasks.channelId} = ${channels.id})`,
    })
    .from(channels)
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, actor.id),
      ),
    )
    .innerJoin(
      intelligenceChannelMappings,
      and(
        eq(intelligenceChannelMappings.channelId, channels.id),
        eq(intelligenceChannelMappings.userId, actor.id),
      ),
    )
    .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, channelAgents.agentId))
    .where(
      and(
        inArray(
          channels.id,
          wanted.map((row) => row.id),
        ),
        isNull(channels.deletedAt),
      ),
    )
    .orderBy(...ROSTER_ORDER, asc(channelAgents.agentId));

  const summaries = new Map<string, ChannelSummary>();
  for (const row of rows) {
    const summary = summaries.get(row.id);
    if (summary) {
      summary.agentIds.push(row.agentId);
      summary.active &&= row.deletedAt === null;
      continue;
    }
    summaries.set(row.id, {
      id: row.id,
      name: row.name,
      agentIds: [row.agentId],
      threadId: row.threadId,
      active: row.deletedAt === null,
      summary: row.channelSummary,
      opening: row.opening,
      lastMessage: row.lastMessage,
      lastMessagePreview: row.lastMessage
        ? truncatePreview(row.lastMessage)
        : null,
      lastMessageAt: row.lastMessageAt,
      lastMessageAgentId: row.lastMessageAgentId,
      createdAt: row.createdAt,
      pinned: row.pinnedAt !== null,
      lastReadAt: row.lastReadAt,
      canRename: row.canRename,
      task: row.task,
    });
  }

  const items = [...summaries.values()];
  const directThreadIds: string[] = [];
  const groupChannelIds: string[] = [];
  for (const item of items) {
    if (item.agentIds.length > 1) groupChannelIds.push(item.id);
    else directThreadIds.push(item.threadId);
  }

  if (directThreadIds.length > 0) {
    const latestDirect = await database
      .selectDistinctOn([channelMessages.threadId], {
        threadId: channelMessages.threadId,
        parts: channelMessages.parts,
        createdAt: channelMessages.createdAt,
      })
      .from(channelMessages)
      .where(inArray(channelMessages.threadId, directThreadIds))
      .orderBy(channelMessages.threadId, desc(channelMessages.seq));

    const byThread = new Map(latestDirect.map((row) => [row.threadId, row]));
    for (const item of items) {
      if (item.agentIds.length > 1) continue;
      const latest = byThread.get(item.threadId);
      if (!latest) continue;
      const preview = previewFromParts(latest.parts);
      if (preview !== null) item.lastMessagePreview = preview;
      if (item.lastMessageAt === null) item.lastMessageAt = latest.createdAt;
    }
  }

  if (groupChannelIds.length > 0) {
    const latestGroup = await database
      .selectDistinctOn([groupMessages.channelId], {
        channelId: groupMessages.channelId,
        text: groupMessages.text,
        details: groupMessages.details,
        createdAt: groupMessages.createdAt,
      })
      .from(groupMessages)
      .where(
        and(
          inArray(groupMessages.channelId, groupChannelIds),
          or(
            ne(groupMessages.status, "running"),
            eq(groupMessages.ownerUserId, actor.id),
          ),
        ),
      )
      .orderBy(
        groupMessages.channelId,
        desc(groupMessages.createdAt),
        desc(groupMessages.id),
      );

    const byChannel = new Map(latestGroup.map((row) => [row.channelId, row]));
    for (const item of items) {
      if (item.agentIds.length <= 1) continue;
      const latest = byChannel.get(item.id);
      if (!latest) continue;
      const preview = previewFromGroupMessage(latest.text, latest.details);
      if (preview !== null) item.lastMessagePreview = preview;
      if (item.lastMessageAt === null) item.lastMessageAt = latest.createdAt;
    }
  }

  return { channels: items, nextCursor };
}
