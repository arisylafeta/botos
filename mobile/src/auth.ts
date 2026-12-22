import { expoClient } from "@better-auth/expo/client";
import { ssoClient } from "@better-auth/sso/client";
import { createAuthClient } from "better-auth/react";
import * as SecureStore from "expo-secure-store";
import { clientHeaders } from "./release";

/**
 * The BotOS server this phone is connected to, and the sign-in client for it. The server is chosen as the app opens
 * (see ./server-gate.tsx): the one a person chose on the Connect screen, else the one the build names. Every screen
 * sits behind that gate, so `serverUrl()` and `authClient()` always have a server when a screen runs.
 */
function createClient(origin: string) {
  const host = new URL(origin).host;
  return createAuthClient({
    baseURL: origin,
    // Sign-in's own requests name the app too; the Expo plugin keeps these and adds the session's cookie.
    fetchOptions: { headers: clientHeaders() },
    plugins: [
      expoClient({
        scheme: "openbotmobile",
        // Sessions are kept per server, so moving between servers never sends one server's cookie to another.
        storagePrefix: `openbot-${host.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
        storage: SecureStore,
      }),
      ssoClient(),
    ],
  });
}

type Connection = { url: string; client: ReturnType<typeof createClient> };
let connection: Connection | null = null;
const listeners = new Set<() => void>();

function connected(): Connection {
  if (!connection)
    throw new Error("Connect to a Supabots server before using the app.");
  return connection;
}

/** The connected server's origin, e.g. `https://bots.example.com` or `http://192.168.1.20:3200`. */
export function serverUrl(): string {
  return connected().url;
}

/** The sign-in client for the connected server. */
export function authClient(): Connection["client"] {
  return connected().client;
}

/** The connected server's origin, or null before one is chosen. */
export function currentServerUrl(): string | null {
  return connection?.url ?? null;
}

/** Connects to an origin already checked by ./server-url's normalizeServerUrl. */
export function connectTo(origin: string) {
  if (connection?.url === origin) return;
  connection = { url: origin, client: createClient(origin) };
  for (const listener of listeners) listener();
}

/** Leaves the connected server, so the Connect screen asks for one. */
export function disconnect() {
  connection = null;
  for (const listener of listeners) listener();
}

/** Tells `listener` whenever the connected server changes (for useSyncExternalStore). */
export function subscribeServer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function signIn(provider: "google" | "microsoft" | "okta") {
  const result = await authClient().signIn.social({
    provider: provider as "google",
    callbackURL: "openbotmobile://",
  });
  if (result.error)
    throw new Error(result.error.message ?? "Could not sign in.");
}
export async function signInEnterprise(email: string) {
  const result = await authClient().signIn.sso({
    email,
    callbackURL: "openbotmobile://",
  });
  if (result.error)
    throw new Error(
      result.error.message ?? "Could not sign in to your organization.",
    );
}
