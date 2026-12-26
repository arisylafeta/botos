import { readFiring } from "@openbot/shared/routine-firing";
import { and, eq, exists, isNull, lt, ne, or, sql } from "drizzle-orm";
import { AgentNotFoundError } from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";
import type { Database } from "../db/client";
import {
  channelAgents,
  channelMemberships,
  channels,
  intelligenceChannelMappings,
  users,
} from "../db/schema";
import { conversationCalled, starterOf } from "./channel-roster";
import {
  type ChannelActivity,
  ChannelNotFoundError,
  ChannelNotOwnerError,
  ChannelPackageOwnedError,
} from "./channel-types";
import { CHANNEL_ACTIVITY_TOPIC, type ChannelActivityEvent } from "./events";
import { firstPlainLine, MAX_TITLE_GRAPHEMES, plainLine } from "./text";
import { channelWorkDto, workIn } from "./working";

const MAX_ACTIVITY_GRAPHEMES = 200;

function previewOf(text: string) {
  return plainLine(text, MAX_ACTIVITY_GRAPHEMES);
}

function openingOf(text: string) {
  return plainLine(readFiring(text) ?? text, MAX_TITLE_GRAPHEMES);
}

export async function announceChannelWork(
  database: Database,
  channelId: string,
  thread: { threadId: string; userId: string } | null,
  busy?: boolean,
): Promise<void> {
  const members = await database
    .select({ userId: channelMemberships.userId })
    .from(channelMemberships)
    .where(eq(channelMemberships.channelId, channelId));
  if (members.length === 0) return;

  const notify = (event: ChannelActivityEvent) =>
    database.execute(
      sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
    );
  const base = {
    channelId,
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    ...(busy === undefined ? {} : { busy }),
  };

  const owner =
    thread && members.some((member) => member.userId === thread.userId)
      ? thread
      : null;
  const others = members
    .map((member) => member.userId)
    .filter((userId) => userId !== owner?.userId);

  if (owner) {
    const [stamp] = await database.execute<{ at: string }>(
      sql`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at`,
    );
    const work =
      (
        await workIn(database, [
          { id: channelId, threadId: owner.threadId, userId: owner.userId },
        ])
      ).get(channelId) ?? [];
    await notify({
      ...base,
      memberIds: [owner.userId],
      work: work.map(channelWorkDto),
      ...(stamp ? { workAt: stamp.at } : {}),
    });
  }
  if (busy !== undefined && others.length > 0) {
    await notify({ ...base, memberIds: others });
  }
}

export async function setChannelPinned(
  database: Database,
  actor: AgentActor,
  channelId: string,
  pinned: boolean,
): Promise<void> {
  await database.transaction(
    async (transaction) => {
      const updated = await transaction
        .update(channelMemberships)
        .set({ pinnedAt: pinned ? new Date() : null })
        .where(
          and(
            eq(channelMemberships.channelId, channelId),
            eq(channelMemberships.userId, actor.id),
            exists(
              transaction
                .select({ one: sql`1` })
                .from(channels)
                .where(
                  and(eq(channels.id, channelId), isNull(channels.deletedAt)),
                ),
            ),
          ),
        )
        .returning({ channelId: channelMemberships.channelId });
      if (updated.length === 0) throw new ChannelNotFoundError(channelId);

      const event: ChannelActivityEvent = {
        channelId,
        memberIds: [actor.id],
        lastMessage: null,
        lastMessageAt: null,
        lastMessageAgentId: null,
        pinned,
      };
      await transaction.execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
      );
    },
    { isolationLevel: "read committed" },
  );
}

export async function markChannelRead(
  database: Database,
  actor: AgentActor,
  channelId: string,
): Promise<void> {
  const updated = await database
    .update(channelMemberships)
    .set({
      lastReadAt: sql`greatest(now(), coalesce((select ${channels.lastMessageAt} from ${channels} where ${channels.id} = ${channelMemberships.channelId}), now()))`,
    })
    .where(
      and(
        eq(channelMemberships.channelId, channelId),
        eq(channelMemberships.userId, actor.id),
        exists(
          database
            .select({ one: sql`1` })
            .from(channels)
            .where(and(eq(channels.id, channelId), isNull(channels.deletedAt))),
        ),
      ),
    )
    .returning({ channelId: channelMemberships.channelId });
  if (updated.length === 0) throw new ChannelNotFoundError(channelId);
}

export async function renameChannel(
  database: Database,
  actor: AgentActor,
  channelId: string,
  title: string | null,
): Promise<string | null> {
  return await database.transaction(
    async (transaction) => {
      const [row] = await transaction
        .select({ starter: starterOf(channels.id) })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)));
      if (!row) throw new ChannelNotFoundError(channelId);
      if (row.starter !== actor.id) throw new ChannelNotOwnerError(channelId);

      const [renamed] = await transaction
        .update(channels)
        .set({ title, updatedAt: new Date() })
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
        .returning({ name: conversationCalled });
      if (!renamed) throw new ChannelNotFoundError(channelId);

      const members = await transaction
        .select({ userId: channelMemberships.userId })
        .from(channelMemberships)
        .where(eq(channelMemberships.channelId, channelId));

      const event: ChannelActivityEvent = {
        channelId,
        memberIds: members.map((member) => member.userId),
        lastMessage: null,
        lastMessageAt: null,
        lastMessageAgentId: null,
        summary: renamed.name,
      };
      await transaction.execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
      );
      return renamed.name;
    },
    { isolationLevel: "read committed" },
  );
}

export async function softDeleteChannel(
  database: Database,
  actor: AgentActor,
  channelId: string,
  discardFailedStart = false,
): Promise<boolean> {
  return await database.transaction(
    async (transaction) => {
      const [row] = await transaction
        .select({ packageId: channels.packageId })
        .from(channels)
        .innerJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .where(eq(channels.id, channelId));
      if (!row) throw new ChannelNotFoundError(channelId);
      if (row.packageId !== null) {
        throw new ChannelPackageOwnedError(channelId);
      }
      const stamped = await transaction
        .update(channels)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
        .returning({
          id: channels.id,
          lastMessageAt: channels.lastMessageAt,
        });
      if (stamped.length === 0) return false;

      if (discardFailedStart && stamped[0]?.lastMessageAt === null) {
        await transaction
          .update(users)
          .set({
            preferences: sql`${users.preferences} - 'starterTourChannelId'`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(users.id, actor.id),
              sql`${users.preferences}->>'starterTourChannelId' = ${channelId}`,
            ),
          );
      }

      const members = await transaction
        .select({ userId: channelMemberships.userId })
        .from(channelMemberships)
        .where(eq(channelMemberships.channelId, channelId));

      const event: ChannelActivityEvent = {
        channelId,
        memberIds: members.map((member) => member.userId),
        lastMessage: null,
        lastMessageAt: null,
        lastMessageAgentId: null,
        deleted: true,
      };
      await transaction.execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
      );
      return true;
    },
    { isolationLevel: "read committed" },
  );
}

export function recordChannelActivity(
  database: Database,
  actor: AgentActor,
  channelId: string,
  activity: ChannelActivity,
  source?: { id: string; enrichFrom?: string },
): Promise<void> {
  return database.transaction(
    async (transaction) => {
      const [membership] = await transaction
        .select({ channelId: channelMemberships.channelId })
        .from(channelMemberships)
        .innerJoin(
          channels,
          and(
            eq(channels.id, channelMemberships.channelId),
            isNull(channels.deletedAt),
          ),
        )
        .where(
          and(
            eq(channelMemberships.channelId, channelId),
            eq(channelMemberships.userId, actor.id),
          ),
        );
      if (!membership) throw new ChannelNotFoundError(channelId);

      if (activity.agentId !== null) {
        const [linked] = await transaction
          .select({ agentId: channelAgents.agentId })
          .from(channelAgents)
          .where(
            and(
              eq(channelAgents.channelId, channelId),
              eq(channelAgents.agentId, activity.agentId),
            ),
          );
        if (!linked) throw new AgentNotFoundError(activity.agentId);
      }

      const lastMessage = previewOf(activity.text);
      const applied = await transaction
        .update(channels)
        .set({
          lastMessage,
          lastMessageSourceId: source?.id ?? null,
          lastMessageAt: activity.at,
          lastMessageAgentId: activity.agentId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(channels.id, channelId),
            or(
              isNull(channels.lastMessageAt),
              lt(channels.lastMessageAt, activity.at),
              source?.enrichFrom !== undefined
                ? and(
                    eq(channels.lastMessageAt, activity.at),
                    eq(channels.lastMessageSourceId, source.id),
                    eq(channels.lastMessage, previewOf(source.enrichFrom)),
                    ne(channels.lastMessage, lastMessage),
                    activity.agentId === null
                      ? isNull(channels.lastMessageAgentId)
                      : eq(channels.lastMessageAgentId, activity.agentId),
                  )
                : undefined,
            ),
          ),
        )
        .returning({ id: channels.id });

      const opening = activity.agentId === null ? openingOf(activity.text) : "";
      const opened =
        opening.length > 0 &&
        (
          await transaction
            .update(channels)
            .set({ opening })
            .where(and(eq(channels.id, channelId), isNull(channels.opening)))
            .returning({ id: channels.id })
        ).length > 0;

      if (applied.length === 0 && !opened) return;

      const members = await transaction
        .select({ userId: channelMemberships.userId })
        .from(channelMemberships)
        .where(eq(channelMemberships.channelId, channelId));
      const memberIds = members.map((member) => member.userId);

      if (applied.length > 0) {
        const event: ChannelActivityEvent = {
          channelId,
          memberIds,
          lastMessage,
          lastMessageAt: activity.at.toISOString(),
          lastMessageAgentId: activity.agentId,
          ...(activity.agentId !== null
            ? {
                firstLine: firstPlainLine(
                  activity.text,
                  MAX_ACTIVITY_GRAPHEMES,
                ),
              }
            : {}),
        };
        await transaction.execute(
          sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
        );
      }
      if (opened) {
        const event: ChannelActivityEvent = {
          channelId,
          memberIds,
          lastMessage: null,
          lastMessageAt: null,
          lastMessageAgentId: null,
          opening,
        };
        await transaction.execute(
          sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
        );
      }
    },
    { isolationLevel: "read committed" },
  );
}

export async function signalThreadWork(
  database: Database,
  threadId: string,
  busy?: boolean,
): Promise<void> {
  const [mapped] = await database
    .select({
      channelId: intelligenceChannelMappings.channelId,
      userId: intelligenceChannelMappings.userId,
    })
    .from(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.threadId, threadId))
    .limit(1);
  if (!mapped) return;
  await announceChannelWork(
    database,
    mapped.channelId,
    { threadId, userId: mapped.userId },
    busy,
  );
}

export async function signalActorChannelBusy(
  database: Database,
  actor: AgentActor,
  channelId: string,
  busy: boolean,
): Promise<void> {
  const [membership] = await database
    .select({
      userId: channelMemberships.userId,
      threadId: intelligenceChannelMappings.threadId,
    })
    .from(channelMemberships)
    .innerJoin(
      channels,
      and(
        eq(channels.id, channelMemberships.channelId),
        isNull(channels.deletedAt),
      ),
    )
    .leftJoin(
      intelligenceChannelMappings,
      and(
        eq(intelligenceChannelMappings.channelId, channelMemberships.channelId),
        eq(intelligenceChannelMappings.userId, channelMemberships.userId),
      ),
    )
    .where(
      and(
        eq(channelMemberships.channelId, channelId),
        eq(channelMemberships.userId, actor.id),
      ),
    )
    .limit(1);
  if (!membership) throw new ChannelNotFoundError(channelId);

  await announceChannelWork(
    database,
    channelId,
    membership.threadId
      ? { threadId: membership.threadId, userId: membership.userId }
      : null,
    busy,
  );
}
