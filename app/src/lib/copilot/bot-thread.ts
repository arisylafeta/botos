import { useCallback, useEffect, useRef, useState } from "react";
import {
  createConversation,
  getConversation,
} from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { type AgentChannel, channelOf } from "@/lib/channels/queries";
import { ClientError } from "@/lib/client";

/**
 * The direct channel the `/bot` screen talks in.
 *
 * Unlike a bare minted thread ID (which has no `channels` row and no
 * `intelligence_channel_mappings` row, so `/api/chat/:threadId` returns 404 and attachments have
 * nowhere to upload), `/bot` backs every Bot conversation with a real direct channel created via
 * `POST /api/v2/organizations/:organizationId/conversations`.
 *
 * Kept per Bot in `localStorage` as `{ channelId, threadId }`, and verified with
 * `GET /api/v2/organizations/:organizationId/conversations/:channelId` on mount so a deleted or
 * inaccessible channel is transparently replaced with a fresh one. Legacy bare thread-id strings
 * stored by earlier builds fail parsing and are replaced immediately.
 */

const KEY = "openbot.bot-thread";

export type RememberedBotChannel = {
  channelId: string;
  threadId: string;
};

/** The one place the storage key is built, so the getter and the setter can never drift apart. */
export function botThreadKey(agentId: string): string {
  return `${KEY}.${agentId}`;
}

/**
 * Parse a stored direct-channel record.
 *
 * Returns `null` for empty values, malformed JSON, or legacy bare thread-id strings so callers
 * always upgrade to a real channel carrying both `channelId` and `threadId`.
 */
export function parseRememberedBotChannel(
  raw: string | null,
): RememberedBotChannel | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { channelId?: unknown }).channelId === "string" &&
      typeof (parsed as { threadId?: unknown }).threadId === "string"
    ) {
      const channelId = (parsed as { channelId: string }).channelId.trim();
      const threadId = (parsed as { threadId: string }).threadId.trim();
      if (channelId && threadId) return { channelId, threadId };
    }
    return null;
  } catch {
    return null;
  }
}

function readRemembered(agentId: string): RememberedBotChannel | null {
  try {
    return parseRememberedBotChannel(
      window.localStorage.getItem(botThreadKey(agentId)),
    );
  } catch {
    // Storage can be unavailable or full. A channel for this visit is better than no chat at all.
    return null;
  }
}

function writeRemembered(agentId: string, channel: AgentChannel): void {
  try {
    const record: RememberedBotChannel = {
      channelId: channel.id,
      threadId: channel.threadId,
    };
    window.localStorage.setItem(botThreadKey(agentId), JSON.stringify(record));
  } catch {
    // As above: the conversation still works, it just will not be remembered next time.
  }
}

function isValidChannel(value: unknown): value is AgentChannel {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<AgentChannel>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.threadId === "string" &&
    candidate.threadId.length > 0 &&
    Array.isArray(candidate.agentIds)
  );
}

async function createDirectChannel(
  agentId: string,
): Promise<AgentChannel | null> {
  try {
    const made = await createConversation(
      organizationId(),
      { botIds: [agentId] },
      { "Idempotency-Key": idempotencyKey() },
      { fallback: "Couldn't start a conversation." },
    );
    if (!made?.conversation) return null;
    const channel = channelOf(made.conversation);
    return isValidChannel(channel) ? channel : null;
  } catch {
    return null;
  }
}

/**
 * Verify a remembered direct channel still exists, is active, and belongs solely to `agentId`.
 *
 * 400/403/404 mean the channel is invalid, inaccessible, or gone and can safely be replaced with a
 * fresh direct channel. Transient failures (5xx/network errors) return `known: undefined` and
 * `unavailable: true` so we keep the remembered channel instead of discarding a real conversation.
 */
async function verifyChannel(
  agentId: string,
  channelId: string,
): Promise<{
  channel?: AgentChannel;
  known: boolean | undefined;
  unavailable: boolean;
}> {
  try {
    const response = await getConversation(organizationId(), channelId);
    if (!response?.conversation) {
      return { known: undefined, unavailable: true };
    }
    const channel = channelOf(response.conversation);
    if (!isValidChannel(channel)) {
      return { known: undefined, unavailable: true };
    }
    const matchesAgent =
      channel.agentIds.length === 1 &&
      channel.agentIds[0] === agentId &&
      channel.active;
    if (!matchesAgent) {
      return { known: false, unavailable: false };
    }
    return { channel, known: true, unavailable: false };
  } catch (error) {
    if (
      error instanceof ClientError &&
      (error.status === 400 || error.status === 403 || error.status === 404)
    ) {
      return { known: false, unavailable: false };
    }
    return { known: undefined, unavailable: true };
  }
}

/**
 * Whether to keep the remembered thread id or start over, given what the check above learned.
 *
 * Only a provable "no" (`known: false`) replaces a remembered conversation; an inconclusive check
 * (`known: undefined`) keeps what was remembered so a transient blip never discards real history.
 * With nothing remembered, every outcome starts fresh.
 */
export function threadToUse(input: {
  remembered: string | null;
  known: boolean | undefined;
}): "remembered" | "fresh" {
  if (input.remembered === null) return "fresh";
  return input.known === false ? "fresh" : "remembered";
}

export type BotThread = {
  /** The resolved direct channel, or `undefined` until loaded or when creation failed. */
  channel: AgentChannel | undefined;
  /** Convenience alias for `channel?.id`, passed to `<Composer channelId={...} />` for uploads. */
  channelId: string | undefined;
  /** The channel's thread id, or `undefined` until resolved. */
  threadId: string | undefined;
  /** Kept for compatibility with live-thread callers; unused for `/api/chat/:threadId` channels. */
  liveThreadId: string | undefined;
  /**
   * `"unavailable"` means verifying a remembered channel hit a transient failure, so this render
   * keeps the remembered channel while letting the user know earlier history couldn't be confirmed.
   */
  history: "ready" | "unavailable";
  /** Non-null when no direct channel could be created for this Bot. */
  error: string | null;
  /** True while a retry or explicit creation request is in flight. */
  retrying: boolean;
  /** Creates a fresh direct channel for this Bot and switches to it. */
  startNew: () => void;
};

export type UseBotThreadOptions = {
  /** Called after a new direct channel is created so callers can refresh the channel list cache. */
  onChannelCreated?: () => void;
};

const START_ERROR = "Couldn't start a conversation.";

/**
 * Resolves and remembers a real direct channel for `/bot` per `agentId`.
 */
export function useBotThread(
  agentId: string,
  options?: UseBotThreadOptions,
): BotThread {
  const [channel, setChannel] = useState<AgentChannel | undefined>(undefined);
  const [history, setHistory] = useState<"ready" | "unavailable">("ready");
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const onChannelCreatedRef = useRef(options?.onChannelCreated);
  onChannelCreatedRef.current = options?.onChannelCreated;

  // Monotonic generation counter guards against stale async resolutions after agent switches or unmount.
  const generationRef = useRef(0);
  // Tracks which generation currently has a channel creation request in flight.
  const creatingGenRef = useRef<number | null>(null);
  // Set once `startNew` has adopted a new channel so an in-flight mount check cannot overwrite it.
  const startedNewRef = useRef(false);
  // Mirrors whether a channel is currently active for this generation so a failed `startNew`
  // leaves an open conversation intact instead of blanking the screen.
  const hasChannelRef = useRef(false);

  useEffect(() => {
    const gen = generationRef.current + 1;
    generationRef.current = gen;
    creatingGenRef.current = null;
    startedNewRef.current = false;
    hasChannelRef.current = false;
    setChannel(undefined);
    setHistory("ready");
    setError(null);
    setRetrying(false);

    const adoptFresh = () => {
      creatingGenRef.current = gen;
      void createDirectChannel(agentId).then((created) => {
        if (creatingGenRef.current === gen) creatingGenRef.current = null;
        if (generationRef.current !== gen) return;
        if (!created) {
          setChannel(undefined);
          hasChannelRef.current = false;
          setHistory("ready");
          setError(START_ERROR);
          return;
        }
        writeRemembered(agentId, created);
        hasChannelRef.current = true;
        setChannel(created);
        setHistory("ready");
        setError(null);
        onChannelCreatedRef.current?.();
      });
    };

    const existing = readRemembered(agentId);
    if (!existing) {
      adoptFresh();
    } else {
      void verifyChannel(agentId, existing.channelId).then((outcome) => {
        if (generationRef.current !== gen || startedNewRef.current) return;
        const decision = threadToUse({
          remembered: existing.channelId,
          known: outcome.known,
        });
        if (decision === "remembered") {
          const resolved: AgentChannel = outcome.channel ?? {
            id: existing.channelId,
            name: "",
            agentIds: [agentId],
            threadId: existing.threadId,
            active: true,
            lastMessageAt: null,
          };
          if (outcome.channel) writeRemembered(agentId, outcome.channel);
          hasChannelRef.current = true;
          setChannel(resolved);
          setHistory(outcome.unavailable ? "unavailable" : "ready");
          setError(null);
        } else {
          adoptFresh();
        }
      });
    }

    return () => {
      generationRef.current += 1;
      creatingGenRef.current = null;
    };
  }, [agentId]);

  const startNew = useCallback(() => {
    const gen = generationRef.current;
    if (creatingGenRef.current === gen) return;
    creatingGenRef.current = gen;
    if (!hasChannelRef.current) setRetrying(true);
    void createDirectChannel(agentId).then((created) => {
      if (creatingGenRef.current === gen) creatingGenRef.current = null;
      if (generationRef.current !== gen) return;
      setRetrying(false);
      if (!created) {
        if (!hasChannelRef.current) setError(START_ERROR);
        return;
      }
      startedNewRef.current = true;
      writeRemembered(agentId, created);
      hasChannelRef.current = true;
      setChannel(created);
      setHistory("ready");
      setError(null);
      onChannelCreatedRef.current?.();
    });
  }, [agentId]);

  return {
    channel,
    channelId: channel?.id,
    threadId: channel?.threadId,
    liveThreadId: undefined,
    history,
    error,
    retrying,
    startNew,
  };
}
