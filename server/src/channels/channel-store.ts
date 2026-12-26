import { and, eq, isNull, or, type SQLWrapper, sql } from "drizzle-orm";
import {
  AgentNotFoundError,
  type AgentProfileStore,
} from "../agents/profile-store";
import type { AgentActor, AgentProfile } from "../agents/profile-types";
import type { Database } from "../db/client";
import {
  botTasks,
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
} from "../db/schema";
import {
  markChannelRead,
  recordChannelActivity,
  renameChannel,
  setChannelPinned,
  signalActorChannelBusy,
  signalThreadWork,
  softDeleteChannel,
} from "./channel-mutations";
import {
  conversationCalled,
  conversationName,
  fetchChannelById,
  fetchRosterPage,
  MAX_CHANNEL_NAME_CODE_POINTS,
  ROSTER_ORDER,
} from "./channel-roster";
import {
  type AgentChannel,
  ChannelSearchInputError,
  type ChannelStore,
  type ChannelTransaction,
  channelSearchProblem,
  DEFAULT_CHANNEL_PAGE,
  DEFAULT_SEARCH_PAGE,
  decodeChannelCursor,
  decodeChannelSearchCursor,
  encodeChannelCursor,
  encodeChannelSearchCursor,
  likeLiteral,
  MAX_CHANNEL_PAGE,
  MAX_SEARCH_PAGE,
  normalizeChannelSearch,
  SEARCH_CURSOR_ERROR,
} from "./channel-types";
import type { ThreadIdentity } from "./thread-identity";
import { workIn } from "./working";

const PRIVATE_AGENT_CHANNEL_DESCRIPTION = "Private agent channel.";

function channelName(names: string[]) {
  const joined = names.join(", ");
  const codePoints = Array.from(joined);
  if (codePoints.length <= MAX_CHANNEL_NAME_CODE_POINTS) return joined;
  return `${codePoints.slice(0, MAX_CHANNEL_NAME_CODE_POINTS - 1).join("")}…`;
}

export function createChannelStore(
  database: Database,
  profileStore: AgentProfileStore,
  threadIdentity: ThreadIdentity,
): ChannelStore {
  const makeChannel = async (
    transaction: ChannelTransaction,
    actor: AgentActor,
    agentIds: string[],
    options?: { title?: string | null },
  ): Promise<AgentChannel> => {
    const profilesById = new Map<string, AgentProfile>();
    for (const agentId of [...agentIds].sort()) {
      const profile = await profileStore.getWithin(transaction, actor, agentId);
      if (!profile) throw new AgentNotFoundError(agentId);
      profilesById.set(agentId, profile);
    }

    const id = `channel_${crypto.randomUUID()}`;
    const threadId = threadIdentity.mint();
    const name = channelName(
      agentIds.map((agentId) => {
        const profile = profilesById.get(agentId);
        if (!profile) throw new AgentNotFoundError(agentId);
        return profile.name;
      }),
    );
    const title = options?.title ?? null;

    await transaction.insert(channels).values({
      id,
      name,
      description: PRIVATE_AGENT_CHANNEL_DESCRIPTION,
      ...(title !== null ? { title } : {}),
    });
    await transaction.insert(channelMemberships).values({
      channelId: id,
      userId: actor.id,
    });
    await transaction
      .insert(channelAgents)
      .values(agentIds.map((agentId) => ({ channelId: id, agentId })));
    await transaction.insert(intelligenceChannelMappings).values({
      userId: actor.id,
      channelId: id,
      threadId,
    });

    return {
      id,
      name,
      agentIds,
      threadId,
      active: true,
      lastMessageAt: null,
      ...(title !== null ? { title } : {}),
    };
  };

  const store: ChannelStore = {
    create(actor, agentIds, transaction, options) {
      if (transaction) {
        return makeChannel(transaction, actor, agentIds, options);
      }
      return database.transaction(
        async (tx) => makeChannel(tx, actor, agentIds, options),
        { isolationLevel: "read committed" },
      );
    },

    async direct(actor, agentId) {
      const found = await database.transaction(
        async (transaction) => {
          await transaction.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`channel:direct:${actor.id}:${agentId}`}))`,
          );
          const [existing] = await transaction
            .select({ id: channels.id })
            .from(channels)
            .innerJoin(
              channelMemberships,
              and(
                eq(channelMemberships.channelId, channels.id),
                eq(channelMemberships.userId, actor.id),
              ),
            )
            .innerJoin(
              channelAgents,
              and(
                eq(channelAgents.channelId, channels.id),
                eq(channelAgents.agentId, agentId),
              ),
            )
            .where(
              and(
                isNull(channels.deletedAt),
                sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channels.id}) = 1`,
                sql`not exists (select 1 from ${botTasks} where ${botTasks.channelId} = ${channels.id})`,
              ),
            )
            .orderBy(...ROSTER_ORDER)
            .limit(1);

          return existing
            ? existing.id
            : await makeChannel(transaction, actor, [agentId]);
        },
        { isolationLevel: "read committed" },
      );

      if (typeof found !== "string") return found;
      const channel = await store.get(actor, found);
      return channel ?? store.create(actor, [agentId]);
    },

    get: (actor, channelId) => fetchChannelById(database, actor, channelId),

    list: (actor, query = {}) =>
      fetchRosterPage(database, actor, {
        limit: Math.min(
          Math.max(query.limit ?? DEFAULT_CHANNEL_PAGE, 1),
          MAX_CHANNEL_PAGE,
        ),
        cursor: decodeChannelCursor(query.cursor),
        encodeCursor: encodeChannelCursor,
        deduplicateDirect: true,
      }),

    async search(actor, { query: raw, cursor: value, limit }) {
      const query = normalizeChannelSearch(raw);
      const problem = channelSearchProblem(query);
      if (problem) throw new ChannelSearchInputError(problem);
      const cursor = value
        ? decodeChannelSearchCursor(value, query)
        : undefined;
      if (value && !cursor) {
        throw new ChannelSearchInputError(SEARCH_CURSOR_ERROR);
      }

      const pattern = `%${likeLiteral(query)}%`;
      const contains = (column: SQLWrapper) =>
        sql`${column} ilike ${pattern} escape '\\'`;
      return fetchRosterPage(database, actor, {
        limit: Math.min(
          Math.max(limit ?? DEFAULT_SEARCH_PAGE, 1),
          MAX_SEARCH_PAGE,
        ),
        cursor,
        match: or(
          contains(conversationCalled),
          contains(channels.opening),
          contains(channels.lastMessage),
          contains(conversationName),
        ),
        encodeCursor: (position) => encodeChannelSearchCursor(position, query),
      });
    },

    setPinned: (actor, channelId, pinned) =>
      setChannelPinned(database, actor, channelId, pinned),

    markRead: (actor, channelId) => markChannelRead(database, actor, channelId),

    rename: (actor, channelId, title) =>
      renameChannel(database, actor, channelId, title),

    softDelete: (actor, channelId, discardFailedStart = false) =>
      softDeleteChannel(database, actor, channelId, discardFailedStart),

    recordActivity: (actor, channelId, activity, source) =>
      recordChannelActivity(database, actor, channelId, activity, source),

    signalBusy: (threadId, busy) => signalThreadWork(database, threadId, busy),

    signalWork: (threadId) => signalThreadWork(database, threadId),

    signalChannelBusy: (actor, channelId, busy) =>
      signalActorChannelBusy(database, actor, channelId, busy),

    workIn: (actor, list) =>
      workIn(
        database,
        list.map((channel) => ({ ...channel, userId: actor.id })),
      ),
  };

  return store;
}
