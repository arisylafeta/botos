/**
 * Same-origin handoff helpers for in-chat app connections.
 *
 * Because `useConnectInNewTab` severs `tab.opener = null`, the popup tab cannot call
 * `window.opener`. Instead, launching from chat stores a short-lived same-origin marker in
 * `localStorage` (`supabots.app-connect.pending:<serverId>`). When the popup finishes and confirms
 * the connection, it broadcasts `{ type: "app-connected", serverId }` on
 * `BroadcastChannel("supabots-app-connect")`, clears the marker, attempts `window.close()`, and
 * displays a clean "Connected — you can close this tab" fallback.
 */

export const APP_CONNECT_CHANNEL = "supabots-app-connect";
export const APP_CONNECT_PENDING_PREFIX = "supabots.app-connect.pending:";
export const OAUTH_COMPLETE_MESSAGE_TYPE = "supabots:oauth-complete";
const PENDING_TTL_MS = 15 * 60 * 1000;

export type AppConnectBroadcastMessage = {
  type: "app-connected";
  serverId: string;
};

export type OAuthCompleteMessage = {
  type: typeof OAUTH_COMPLETE_MESSAGE_TYPE;
  appId: string;
  status: "connected" | "failed";
};

/**
 * Subscribe to same-origin `postMessage` completion notices sent by the self-closing OAuth popup.
 * Rejects any message whose `event.origin` does not strictly equal `window.location.origin`.
 */
export function subscribeOAuthComplete(
  onComplete: (message: OAuthCompleteMessage) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: MessageEvent<unknown>) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as Partial<OAuthCompleteMessage> | null;
    if (
      data &&
      data.type === OAUTH_COMPLETE_MESSAGE_TYPE &&
      typeof data.appId === "string" &&
      data.appId.trim() &&
      (data.status === "connected" || data.status === "failed")
    ) {
      onComplete({
        type: OAUTH_COMPLETE_MESSAGE_TYPE,
        appId: data.appId.trim(),
        status: data.status,
      });
    }
  };
  window.addEventListener("message", handler);
  return () => window.removeEventListener("message", handler);
}

export function markAppConnectPending(serverId: string): void {
  const key = serverId.trim();
  if (!key) return;
  try {
    window.localStorage.setItem(
      `${APP_CONNECT_PENDING_PREFIX}${key}`,
      String(Date.now()),
    );
  } catch {
    // Ignore storage errors (private browsing / quota).
  }
}

export function hasAppConnectPending(serverId: string): boolean {
  const key = serverId.trim();
  if (!key) return false;
  try {
    const raw = window.localStorage.getItem(
      `${APP_CONNECT_PENDING_PREFIX}${key}`,
    );
    if (!raw) return false;
    const stampedAt = Number(raw);
    if (
      !Number.isFinite(stampedAt) ||
      Date.now() - stampedAt > PENDING_TTL_MS
    ) {
      window.localStorage.removeItem(`${APP_CONNECT_PENDING_PREFIX}${key}`);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function clearAppConnectPending(serverId: string): void {
  const key = serverId.trim();
  if (!key) return;
  try {
    window.localStorage.removeItem(`${APP_CONNECT_PENDING_PREFIX}${key}`);
  } catch {
    // Ignore storage errors.
  }
}

export function broadcastAppConnected(serverId: string): void {
  const key = serverId.trim();
  if (!key || typeof BroadcastChannel === "undefined") return;
  try {
    const channel = new BroadcastChannel(APP_CONNECT_CHANNEL);
    const message: AppConnectBroadcastMessage = {
      type: "app-connected",
      serverId: key,
    };
    channel.postMessage(message);
    channel.close();
  } catch {
    // Ignore BroadcastChannel errors in restricted contexts.
  }
}

export function subscribeAppConnected(
  onConnected: (serverId: string) => void,
): () => void {
  if (typeof BroadcastChannel === "undefined") return () => {};
  try {
    const channel = new BroadcastChannel(APP_CONNECT_CHANNEL);
    const handler = (event: MessageEvent<unknown>) => {
      const data = event.data as Partial<AppConnectBroadcastMessage> | null;
      if (
        data &&
        data.type === "app-connected" &&
        typeof data.serverId === "string" &&
        data.serverId.trim()
      ) {
        onConnected(data.serverId.trim());
      }
    };
    channel.addEventListener("message", handler);
    return () => {
      channel.removeEventListener("message", handler);
      channel.close();
    };
  } catch {
    return () => {};
  }
}
