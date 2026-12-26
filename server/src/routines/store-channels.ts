import { and, eq, isNull, sql } from "drizzle-orm";
import { conversationCalled, ROSTER_ORDER } from "../automation/channel-port";
import type { Database } from "../db/client";
import {
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  responsibilities,
  routines,
} from "../db/schema";
import {
  type ConversationCandidate,
  listConversationChoices,
  MAX_NAMED_CHANNELS,
  NO_CHANNEL_AT_ALL,
  NO_SHARED_CHANNEL,
  RoutineNotFoundError,
  RoutineRefusedError,
  type RoutineRow,
  type RoutineTransaction,
} from "./types";

export async function conversationOfThread(
  ownerUserId: string,
  agentId: string,
  threadId: string,
  handle: Database | RoutineTransaction,
): Promise<string | null> {
  const [row] = await handle
    .select({ id: channels.id })
    .from(intelligenceChannelMappings)
    .innerJoin(
      channels,
      and(
        eq(channels.id, intelligenceChannelMappings.channelId),
        isNull(channels.deletedAt),
      ),
    )
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, ownerUserId),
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
        eq(intelligenceChannelMappings.threadId, threadId),
        eq(intelligenceChannelMappings.userId, ownerUserId),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

export async function conversationsWithAgent(
  ownerUserId: string,
  agentId: string,
  handle: Database | RoutineTransaction,
): Promise<ConversationCandidate[]> {
  return await handle
    .select({
      id: channels.id,
      summary: conversationCalled,
      opening: channels.opening,
      lastMessage: channels.lastMessage,
    })
    .from(channels)
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channels.id),
        eq(channelMemberships.userId, ownerUserId),
      ),
    )
    .innerJoin(
      channelAgents,
      and(
        eq(channelAgents.channelId, channels.id),
        eq(channelAgents.agentId, agentId),
      ),
    )
    .where(isNull(channels.deletedAt))
    .orderBy(...ROSTER_ORDER)
    .limit(MAX_NAMED_CHANNELS + 1);
}

export async function resolveRoutineChannel(
  ownerUserId: string,
  agentId: string,
  wanted: { channelId?: string; threadId?: string },
  handle: Database | RoutineTransaction,
): Promise<string> {
  const here = wanted.threadId
    ? await conversationOfThread(ownerUserId, agentId, wanted.threadId, handle)
    : null;

  if (wanted.channelId !== undefined) {
    const [found] = await handle
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, ownerUserId),
        ),
      )
      .innerJoin(
        channelAgents,
        and(
          eq(channelAgents.channelId, channels.id),
          eq(channelAgents.agentId, agentId),
        ),
      )
      .where(and(eq(channels.id, wanted.channelId), isNull(channels.deletedAt)))
      .limit(1);
    if (found) return found.id;
    const shared = await conversationsWithAgent(ownerUserId, agentId, handle);
    if (shared.length === 0) throw new RoutineRefusedError(NO_SHARED_CHANNEL);
    throw new RoutineRefusedError(
      `${NO_SHARED_CHANNEL} These are the ones we share: ${listConversationChoices(shared, here)}. Pass one of these ids as channelId.`,
    );
  }

  if (here) return here;
  const candidates = await conversationsWithAgent(ownerUserId, agentId, handle);
  const only = candidates[0];
  if (!only) throw new RoutineRefusedError(NO_CHANNEL_AT_ALL);
  if (candidates.length > 1) {
    throw new RoutineRefusedError(
      `You have more than one conversation with me: ${listConversationChoices(candidates, here)}. Ask which one it should post in, offering each by its title, and pass the id of the one they choose as channelId.`,
    );
  }
  return only.id;
}

export async function countEnabledRoutines(
  handle: RoutineTransaction,
  ownerUserId: string,
): Promise<number> {
  const [row] = await handle
    .select({ total: sql<number>`count(*)::int` })
    .from(routines)
    .where(
      and(eq(routines.ownerUserId, ownerUserId), eq(routines.enabled, true)),
    );
  return row?.total ?? 0;
}

export async function resolveRoutineGoal(
  ownerUserId: string,
  agentId: string,
  instruction: string,
  goalId: string | undefined,
  connection: Database | RoutineTransaction,
): Promise<{ id: string; title: string } | null> {
  const goals = await connection
    .select({
      id: responsibilities.id,
      title: responsibilities.title,
      status: responsibilities.status,
    })
    .from(responsibilities)
    .where(
      and(
        eq(responsibilities.ownerUserId, ownerUserId),
        eq(responsibilities.agentId, agentId),
      ),
    );
  if (goalId !== undefined) {
    const goal = goals.find((candidate) => candidate.id === goalId);
    if (!goal)
      throw new RoutineRefusedError(
        "There is no goal of yours with that id for me. Take its id from list_goals.",
        "goal_not_found",
      );
    if (goal.status === "completed")
      throw new RoutineRefusedError(
        `"${goal.title}" is complete, so a routine can't run it. Ask the person whether to set it up again as a new goal.`,
        "goal_complete",
      );
    return goal;
  }
  return (
    goals.find(
      (goal) => goal.status !== "completed" && instruction.includes(goal.id),
    ) ?? null
  );
}

export async function refuseCompletedGoal(
  transaction: RoutineTransaction,
  ownerUserId: string,
  goalId: string,
): Promise<void> {
  const [goal] = await transaction
    .select({
      title: responsibilities.title,
      status: responsibilities.status,
    })
    .from(responsibilities)
    .where(
      and(
        eq(responsibilities.id, goalId),
        eq(responsibilities.ownerUserId, ownerUserId),
      ),
    )
    .for("share");
  if (goal?.status === "completed")
    throw new RoutineRefusedError(
      `"${goal.title}" is complete, so a routine can't run it. Ask the person whether to set it up again as a new goal.`,
      "goal_complete",
    );
}

export async function withEnabledCapLock<T>(
  database: Database,
  ownerUserId: string,
  work: (transaction: RoutineTransaction) => Promise<T>,
): Promise<T> {
  return await database.transaction(async (transaction) => {
    await transaction.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`routine-cap-${ownerUserId}`}))`,
    );
    return await work(transaction);
  });
}

export async function loadOwnedRoutine(
  ownerUserId: string,
  id: string,
  handle: Database | RoutineTransaction,
): Promise<RoutineRow> {
  const [row] = await handle
    .select()
    .from(routines)
    .where(and(eq(routines.id, id), eq(routines.ownerUserId, ownerUserId)))
    .limit(1);
  if (!row) throw new RoutineNotFoundError();
  return row;
}
