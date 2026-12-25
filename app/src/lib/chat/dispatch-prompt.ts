import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import {
  createConversation,
  getConversation,
} from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
  channelListQueryOptions,
  channelOf,
} from "@/lib/channels/queries";
import { chatBasePath, steerChatRun } from "@/lib/chat/transport";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "@/lib/chat/types";
import { ClientError, tryClient } from "@/lib/client";
import {
  botThreadKey,
  parseRememberedBotChannel,
  type RememberedBotChannel,
} from "@/lib/copilot/bot-thread";
import { newId } from "@/lib/new-id";

export type ResolvedDirectChannel = {
  channelId: string;
  threadId: string;
  created: boolean;
};

export type ResolveDirectChannelDeps = {
  queryClient?: QueryClient;
  getConversationFn?: typeof getConversation;
  createConversationFn?: typeof createConversation;
  readRemembered?: (agentId: string) => RememberedBotChannel | null;
  writeRemembered?: (agentId: string, record: RememberedBotChannel) => void;
};

export type DispatchPromptDeps = {
  fetchClient?: typeof tryClient;
  steerRun?: typeof steerChatRun;
  createId?: typeof newId;
};

function activityOf(channel: ChannelSummary): string {
  return channel.lastMessageAt ?? channel.createdAt;
}

export function findDirectChannelInRoster(
  agentId: string,
  channels: readonly ChannelSummary[] | undefined,
): ChannelSummary | null {
  if (!channels) return null;
  let best: ChannelSummary | null = null;
  for (const channel of channels) {
    if (
      !channel.active ||
      channel.task ||
      channel.agentIds.length !== 1 ||
      channel.agentIds[0] !== agentId ||
      !channel.id ||
      !channel.threadId
    ) {
      continue;
    }
    if (!best || activityOf(channel) > activityOf(best)) {
      best = channel;
    }
  }
  return best;
}

function defaultReadRememberedChannel(
  agentId: string,
): RememberedBotChannel | null {
  try {
    return parseRememberedBotChannel(
      window.localStorage.getItem(botThreadKey(agentId)),
    );
  } catch {
    return null;
  }
}

function defaultWriteRememberedChannel(
  agentId: string,
  record: RememberedBotChannel,
): void {
  try {
    window.localStorage.setItem(botThreadKey(agentId), JSON.stringify(record));
  } catch {
    // Storage may be unavailable or full.
  }
}

async function loadRosterChannels(
  queryClient: QueryClient | undefined,
): Promise<ChannelSummary[] | undefined> {
  if (!queryClient) return undefined;
  const cached = queryClient.getQueryData<InfiniteData<ChannelPage>>(
    channelKeys.list(),
  );
  if (cached?.pages) {
    return cached.pages.flatMap((page) => page.channels);
  }
  try {
    const data = await queryClient.ensureInfiniteQueryData(
      channelListQueryOptions(),
    );
    return data.pages.flatMap((page) => page.channels);
  } catch {
    return undefined;
  }
}

/**
 * Resolves the canonical direct channel for `agentId`:
 * 1. Existing active 1-agent non-task direct channel from the workspace roster
 * 2. Remembered direct channel in `localStorage` (verified against the server)
 * 3. Newly created direct conversation
 */
export async function resolveOrCreateDirectChannel(
  agentId: string,
  deps: ResolveDirectChannelDeps = {},
): Promise<ResolvedDirectChannel> {
  const {
    queryClient,
    getConversationFn = getConversation,
    createConversationFn = createConversation,
    readRemembered = defaultReadRememberedChannel,
    writeRemembered = defaultWriteRememberedChannel,
  } = deps;

  const rosterChannels = await loadRosterChannels(queryClient);
  const existing = findDirectChannelInRoster(agentId, rosterChannels);
  if (existing) {
    writeRemembered(agentId, {
      channelId: existing.id,
      threadId: existing.threadId,
    });
    return {
      channelId: existing.id,
      threadId: existing.threadId,
      created: false,
    };
  }

  const remembered = readRemembered(agentId);
  if (remembered) {
    try {
      const response = await getConversationFn(
        organizationId(),
        remembered.channelId,
      );
      if (response?.conversation) {
        const channel = channelOf(response.conversation);
        if (
          channel.id &&
          channel.threadId &&
          channel.active &&
          !channel.task &&
          channel.agentIds.length === 1 &&
          channel.agentIds[0] === agentId
        ) {
          return {
            channelId: channel.id,
            threadId: channel.threadId,
            created: false,
          };
        }
      }
    } catch (error) {
      // Keep going and create a fresh direct channel on 400/403/404; reuse the remembered
      // channel on transient failures so offline/flaky networks don't split Bot history.
      const invalid =
        error instanceof ClientError &&
        (error.status === 400 || error.status === 403 || error.status === 404);
      if (!invalid) {
        return {
          channelId: remembered.channelId,
          threadId: remembered.threadId,
          created: false,
        };
      }
    }
  }

  const made = await createConversationFn(
    organizationId(),
    { botIds: [agentId] },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Couldn't start a conversation." },
  );
  if (!made?.conversation) {
    throw new Error("Couldn't start a conversation.");
  }
  const channel = channelOf(made.conversation);
  if (!channel.id || !channel.threadId) {
    throw new Error("Couldn't start a conversation.");
  }
  writeRemembered(agentId, {
    channelId: channel.id,
    threadId: channel.threadId,
  });
  return {
    channelId: channel.id,
    threadId: channel.threadId,
    created: true,
  };
}

/**
 * Dispatches a prompt to `threadId` in the background (releasing the SSE body immediately so
 * the caller stays on Home). Falls back to steering if a run is already active (HTTP 409).
 */
export async function dispatchPromptToThread(
  threadId: string,
  prompt: string,
  deps: DispatchPromptDeps = {},
): Promise<void> {
  const {
    fetchClient = tryClient,
    steerRun = steerChatRun,
    createId = newId,
  } = deps;

  const response = await fetchClient(chatBasePath(threadId), {
    method: "POST",
    headers: {
      [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
    },
    body: {
      message: {
        id: createId(),
        parts: [{ type: "text", text: prompt }],
      },
    },
  });

  if (response.ok) {
    // The server runs the Bot turn detached from the HTTP response stream; release the SSE body
    // immediately so the user stays on Home without holding an open stream.
    void response.body?.cancel().catch(() => {});
    return;
  }

  if (response.status === 409) {
    const steered = await steerRun(threadId, prompt);
    if (steered.steered) return;
  }

  const payload = (await response.json().catch(() => null)) as {
    error?: unknown;
  } | null;
  throw new Error(
    typeof payload?.error === "string"
      ? payload.error
      : "Couldn't send message to this Bot.",
  );
}
