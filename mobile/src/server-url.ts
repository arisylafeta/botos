/**
 * Which BotOS server the phone talks to, and whether an address a person typed is one it can use.
 *
 * A build may name its server (EXPO_PUBLIC_BOTOS_URL, else the older EXPO_PUBLIC_OPENBOT_URL or EXPO_PUBLIC_SERVER_URL);
 * a person may also type any self-hosted server's address on the Connect screen, which is kept on the phone and wins
 * over the build's. Nothing here goes through a cloud relay: the app talks to the address itself.
 *
 * Nothing here imports React Native, so tests drive every decision as it runs on the phone.
 */

export type ServerUrlResult =
  | { ok: true; url: string }
  | { ok: false; reason: string };

/**
 * Whether a host is on this network or this device (loopback, private ranges, link-local, Tailscale's CGNAT range,
 * `.local`/`.lan`/`.internal`/`.home.arpa` names, IPv6 unique-local). Plain `http://` is allowed only for these.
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
 * The server's origin from what a person typed or a build named: trimmed, `https://` assumed when no scheme is given,
 * and refused when it is not http(s), carries credentials, a query, a fragment or a path, or is plain `http://` to a
 * public host outside a development build.
 */
export function normalizeServerUrl(
  input: string,
  { allowHttp }: { allowHttp: boolean },
): ServerUrlResult {
  const typed = input.trim();
  if (!typed)
    return { ok: false, reason: "Enter your Supabots server's address." };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed)
    ? typed
    : `https://${typed}`;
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
  if (url.protocol === "http:" && !allowHttp && !isPrivateHost(url.hostname))
    return {
      ok: false,
      reason:
        "Use https:// for a server on the internet. Plain http:// works only on your own network.",
    };
  return { ok: true, url: url.origin };
}

/** The variables a build may name its server with, as Expo inlines them. */
export type ServerUrlEnvironment = {
  EXPO_PUBLIC_BOTOS_URL?: string;
  EXPO_PUBLIC_OPENBOT_URL?: string;
  EXPO_PUBLIC_SERVER_URL?: string;
};

/** The server the build names, if any: EXPO_PUBLIC_BOTOS_URL first, then the older names. Empty values don't count. */
export function configuredServerUrl(env: ServerUrlEnvironment): string | null {
  for (const value of [
    env.EXPO_PUBLIC_BOTOS_URL,
    env.EXPO_PUBLIC_OPENBOT_URL,
    env.EXPO_PUBLIC_SERVER_URL,
  ])
    if (value?.trim()) return value.trim();
  return null;
}

/**
 * The server to connect to at launch: the one a person chose on this phone, else the one the build names, each only
 * when it is still a usable address. Null means the Connect screen asks.
 */
export function startingServerUrl(
  saved: string | null,
  env: ServerUrlEnvironment,
  options: { allowHttp: boolean },
): string | null {
  for (const candidate of [saved, configuredServerUrl(env)]) {
    if (!candidate) continue;
    const normalized = normalizeServerUrl(candidate, options);
    if (normalized.ok) return normalized.url;
  }
  return null;
}

/** How long each probe may take before the server counts as not answering. */
export const PROBE_TIMEOUT_MS = 8_000;

/**
 * Whether a BotOS server answers at `origin`: `/health` answers 2xx, and the deployment description
 * (`/api/v2/organizations/default/deployment`, which answers before sign-in) is a JSON object.
 */
export async function probeServer(
  origin: string,
  {
    fetch: fetcher = globalThis.fetch,
    timeoutMs = PROBE_TIMEOUT_MS,
    headers = {},
  }: {
    fetch?: typeof globalThis.fetch;
    timeoutMs?: number;
    headers?: Record<string, string>;
  } = {},
): Promise<ServerUrlResult> {
  async function get(path: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetcher(`${origin}${path}`, {
        headers: { accept: "application/json", ...headers },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }
  let health: Response;
  try {
    health = await get("/health");
  } catch {
    return {
      ok: false,
      reason: `Nothing answered at ${origin}. Check the address and that the server is running.`,
    };
  }
  if (!health.ok)
    return {
      ok: false,
      reason: `${origin} answered ${health.status} to its health check. Is this a Supabots server?`,
    };
  let deployment: Response;
  try {
    deployment = await get("/api/v2/organizations/default/deployment");
  } catch {
    return {
      ok: false,
      reason: `${origin} stopped answering. Try again.`,
    };
  }
  if (!deployment.ok)
    return {
      ok: false,
      reason: `${origin} isn't a Supabots server (its deployment answered ${deployment.status}).`,
    };
  try {
    const body: unknown = await deployment.json();
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new Error("not an object");
  } catch {
    return {
      ok: false,
      reason: `${origin} isn't a Supabots server (its deployment isn't JSON).`,
    };
  }
  return { ok: true, url: origin };
}
