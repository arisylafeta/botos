/**
 * A BotOS server that runs somewhere else: a VPS (`https://bots.example.com`) or a machine on the person's own network
 * (`http://192.168.1.20:3200`). With one chosen, the window opens that server's own web app and signs in there, and
 * nothing is installed, downloaded or started on this computer. No cloud relay is involved.
 *
 * Where the choice comes from, first match wins:
 * 1. what the person chose on this computer (the launcher's "Connect to your BotOS server", kept in the setup page's
 *    localStorage), which may also be "this computer" to set aside the build's server;
 * 2. `SUPABOTS_SERVER_URL`, read as the launcher is built (`vite.config.ts`).
 *
 * Nothing here touches the DOM or Tauri, so tests drive every decision.
 */

/** Where the person's choice is kept, in the setup page's localStorage. */
export const REMOTE_SERVER_KEY = "botos.remoteServerUrl";

/** Kept under {@link REMOTE_SERVER_KEY} when the person chose this computer over the build's server. */
export const THIS_COMPUTER = "this-computer";

export type RemoteServerResult =
  | { ok: true; url: string }
  | { ok: false; reason: string };

/**
 * Whether a host is on this network or this computer (loopback, private ranges, link-local, Tailscale's CGNAT range,
 * `.local`/`.lan`/`.internal`/`.home.arpa` names, IPv6 unique-local). Plain `http://` is allowed only for these.
 * The phone app carries the same rule (mobile/src/server-url.ts).
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (/\.(local|lan|internal|home\.arpa)$/.test(host)) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (host.includes(":"))
    return (
      host === "::1" ||
      /^f[cd][0-9a-f]{2}:/.test(host) ||
      /^fe[89ab][0-9a-f]:/.test(host)
    );
  return false;
}

/**
 * The server's origin from what a person typed or a build named: trimmed, `https://` assumed with no scheme, and
 * refused when it is not http(s), carries a name, password, query, fragment or path, or is plain `http://` to a host
 * on the internet.
 */
export function normalizeRemoteServer(typed: string): RemoteServerResult {
  const trimmed = typed.trim();
  if (!trimmed)
    return { ok: false, reason: "Enter your Supabots server's address." };
  if (/\s/.test(trimmed))
    return { ok: false, reason: "An address has no spaces in it." };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, reason: "That isn't a web address." };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return {
      ok: false,
      reason: "The address must start with https:// or http://.",
    };
  if (!url.hostname) return { ok: false, reason: "That isn't a web address." };
  if (url.username || url.password || url.search || url.hash)
    return {
      ok: false,
      reason:
        "Use the server's address without a name, password, query or # part.",
    };
  if (url.pathname !== "/" && url.pathname !== "")
    return {
      ok: false,
      reason:
        "Use the server's address without a path, like https://bots.example.com.",
    };
  if (url.protocol === "http:" && !isPrivateHost(url.hostname))
    return {
      ok: false,
      reason:
        "Use https:// for a server on the internet. Plain http:// works only on your own network.",
    };
  return { ok: true, url: url.origin };
}

/**
 * The server to open at launch, or null for this computer. A kept choice wins over the build's `SUPABOTS_SERVER_URL`;
 * an address that is no longer usable counts as none.
 */
export function remoteServerFrom({
  saved,
  env,
}: {
  saved: string | null | undefined;
  env: string | null | undefined;
}): string | null {
  if (saved === THIS_COMPUTER) return null;
  for (const candidate of [saved, env]) {
    if (!candidate?.trim()) continue;
    const normalized = normalizeRemoteServer(candidate);
    if (normalized.ok) return normalized.url;
  }
  return null;
}

/** The storage the choice is kept in: the setup page's localStorage, or a stand-in in tests. */
export type ChoiceStorage = Pick<Storage, "getItem" | "setItem">;

/** What this computer has kept: a server's origin, {@link THIS_COMPUTER}, or null. Storage that fails is none. */
export function savedRemoteServer(storage: ChoiceStorage | undefined) {
  try {
    return storage?.getItem(REMOTE_SERVER_KEY) ?? null;
  } catch {
    return null;
  }
}

/** Keeps a server's origin, or {@link THIS_COMPUTER}. */
export function keepRemoteServer(
  storage: ChoiceStorage | undefined,
  choice: string,
) {
  try {
    storage?.setItem(REMOTE_SERVER_KEY, choice);
  } catch {
    // A launcher that cannot keep the choice asks again next time; nothing else depends on it.
  }
}

/** How long the server may take to answer before it counts as not answering. */
export const REACH_TIMEOUT_MS = 8_000;

/**
 * Whether anything answers at `origin`'s `/health`. The launcher's page is not the server's own, and the server sends
 * no CORS headers, so the answer itself can't be read here (`no-cors`): this tells a server that is down, or an address
 * that leads nowhere, from one that answers. The server's own pages then show whether it is BotOS.
 */
export async function reachRemoteServer(
  origin: string,
  {
    fetch: fetcher = globalThis.fetch,
    timeoutMs = REACH_TIMEOUT_MS,
  }: { fetch?: typeof globalThis.fetch; timeoutMs?: number } = {},
): Promise<RemoteServerResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetcher(`${origin}/health`, {
      mode: "no-cors",
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
    });
    return { ok: true, url: origin };
  } catch {
    return {
      ok: false,
      reason: `Nothing answered at ${origin}. Check the address and that the server is running.`,
    };
  } finally {
    clearTimeout(timer);
  }
}
