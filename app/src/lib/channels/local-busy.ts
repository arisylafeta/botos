import { useSyncExternalStore } from "react";

type BusyEntry = {
  agentId?: string;
};

type Listener = () => void;

/**
 * In-tab registry of conversations actively streaming right now.
 *
 * The server treats `busy` as transient (announced over the socket, never stored in Postgres),
 * so a roster refetch or a disconnected/slow WebSocket drops it. Mirroring this tab's own active
 * runs here keeps the sidebar row's avatar dancing from the exact frame streaming begins until it
 * ends — across `/channel/$channelId`, `/bot` (including not-yet-listed Bots), and `/group/$channelId`.
 */
const busyChannels = new Map<string, BusyEntry>();
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Mark a channel (and optionally its sole Bot for direct chats) locally busy or idle. */
export function setLocalChannelBusy(
  channelId: string,
  busy: boolean,
  agentId?: string,
): void {
  if (busy) {
    const prev = busyChannels.get(channelId);
    if (prev && prev.agentId === agentId) return;
    busyChannels.set(channelId, agentId ? { agentId } : {});
    emit();
    return;
  }
  if (!busyChannels.has(channelId)) return;
  busyChannels.delete(channelId);
  emit();
}

/** Read whether `channelId` (or a direct conversation for `agentId`) is actively streaming in this tab. */
export function isLocalChannelBusy(
  channelId?: string,
  agentId?: string,
): boolean {
  if (channelId && busyChannels.has(channelId)) return true;
  if (agentId) {
    for (const entry of busyChannels.values()) {
      if (entry.agentId === agentId) return true;
    }
  }
  return false;
}

/** Subscribe one sidebar row to its own boolean busy state so unrelated rows never re-render. */
export function useLocalChannelBusy(
  channelId?: string,
  agentId?: string,
): boolean {
  return useSyncExternalStore(
    subscribe,
    () => isLocalChannelBusy(channelId, agentId),
    () => false,
  );
}

/** Clear all local busy entries (used by tests between runs). */
export function resetLocalChannelBusy(): void {
  if (busyChannels.size === 0) return;
  busyChannels.clear();
  emit();
}
