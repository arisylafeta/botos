import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import {
  refreshNotificationPermission,
  requestNotificationPermission,
} from "./permission";

export type PushConfig = {
  enabled: boolean;
  publicKey: string | null;
  subscriptionCount: number;
  cooldownSeconds: number;
};

export type PushTestResult = {
  sent: number;
  failed: number;
  pruned: number;
  enabled?: boolean;
};

export const PUSH_CONFIG_QUERY_KEY = ["push", "config"] as const;

export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/** True on iPhone/iPad Safari outside an installed Home Screen web app. */
export function isIosNonStandalone(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  const ua = navigator.userAgent ?? "";
  const isIosDevice =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!isIosDevice) return false;
  const standaloneNav = (navigator as Navigator & { standalone?: boolean })
    .standalone;
  const standaloneMedia =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  return !standaloneNav && !standaloneMedia;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    output[i] = raw.charCodeAt(i);
  }
  return output;
}

let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null =
  null;

/** Register `/sw.js` cleanly on app startup; safe no-op in SSR/tests/unsupported browsers. */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (
    typeof window === "undefined" ||
    typeof navigator === "undefined" ||
    !("serviceWorker" in navigator)
  ) {
    return Promise.resolve(null);
  }
  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .catch(() => null);
  }
  return swRegistrationPromise;
}

async function getReadyRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!isPushSupported()) return null;
  const reg = await registerServiceWorker();
  if (!reg) return null;
  return navigator.serviceWorker.ready.catch(() => reg);
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration("/");
    if (!existing) return null;
    return await existing.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function fetchPushConfig(): Promise<PushConfig> {
  const response = await client("/api/push/config", {
    fallback: "Couldn't load push notification settings.",
  });
  return (await response.json()) as PushConfig;
}

export function pushConfigQueryOptions() {
  return queryOptions({
    queryKey: PUSH_CONFIG_QUERY_KEY,
    queryFn: fetchPushConfig,
    staleTime: 30_000,
  });
}

export async function subscribeToWebPush(
  publicKey: string,
): Promise<PushSubscription> {
  if (!isPushSupported()) {
    throw new Error("Push notifications aren't supported in this browser.");
  }
  const permission = await requestNotificationPermission();
  if (permission !== "granted") {
    throw new Error(
      "Notifications are blocked. Allow them in your browser settings to continue.",
    );
  }
  const registration = await getReadyRegistration();
  if (!registration) {
    throw new Error("Couldn't register the notification service worker.");
  }
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    const keyBytes = urlBase64ToUint8Array(publicKey);
    const applicationServerKey = keyBytes.buffer.slice(
      keyBytes.byteOffset,
      keyBytes.byteOffset + keyBytes.byteLength,
    ) as ArrayBuffer;
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  }
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) {
    throw new Error("The browser returned an incomplete push subscription.");
  }
  await client("/api/push/subscriptions", {
    method: "POST",
    body: {
      endpoint: json.endpoint,
      keys: { p256dh, auth },
      userAgent: navigator.userAgent,
    },
    fallback: "Couldn't save push notifications for this device.",
  });
  refreshNotificationPermission();
  return subscription;
}

export async function unsubscribeFromWebPush(): Promise<void> {
  const subscription = await getExistingPushSubscription();
  if (!subscription) return;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe().catch(() => {});
  await client("/api/push/subscriptions", {
    method: "DELETE",
    body: { endpoint },
    fallback: "Couldn't turn off push notifications for this device.",
  });
}

export async function sendTestWebPush(): Promise<PushTestResult> {
  const response = await client("/api/push/test", {
    method: "POST",
    fallback: "Couldn't send a test notification.",
  });
  return (await response.json()) as PushTestResult;
}

export async function updatePushCooldown(
  cooldownSeconds: number,
): Promise<{ cooldownSeconds: number }> {
  const response = await client("/api/push/config", {
    method: "PATCH",
    body: { cooldownSeconds },
    fallback: "Couldn't update the notification cooldown.",
  });
  return (await response.json()) as { cooldownSeconds: number };
}
