/**
 * SSRF + async-DNS guarded WebSocket upgrade probe and socket factory for external agent gateways.
 *
 * Delegates all IP/metadata/DNS validation to `server/src/net/safe-fetch.ts` and
 * cross-origin credential scrubbing to `server/src/net/credential-scrub.ts`.
 */
import {
  EndpointNotAllowedError,
  NOT_DIALLED,
  sameCredentialScope,
  withoutCredentials,
} from "./credential-scrub";
import type { DnsLookup } from "./safe-fetch";

const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type WsEndpointDnsVerdict =
  | { allowed: true; url: string; dialUrl: string }
  | { allowed: false; reason: string };

export type WsCheckFn = (
  raw: unknown,
  options?: {
    allowPrivateHosts?: boolean;
    allowedHosts?: ReadonlySet<string>;
    thisMachineHost?: string;
    dnsLookup?: DnsLookup;
  },
) => Promise<WsEndpointDnsVerdict>;

export type WsDialOptions = {
  allowPrivateHosts?: boolean;
  allowedHosts?: ReadonlySet<string>;
  thisMachineHost?: string;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookup;
  onRefusal?: (refusal: { address: string; reason: string }) => void;
};

export type AgentWebSocketFactoryOptions = WsDialOptions & {
  createWebSocketImpl?: (
    url: string,
    headers?: Record<string, string>,
  ) => WebSocket;
};

function makeRefuser(
  onRefusal?: (refusal: { address: string; reason: string }) => void,
) {
  return (address: string, reason: string) => {
    try {
      onRefusal?.({ address, reason });
    } catch {
      // Swallow reporter errors so refusals always hold.
    }
    return new EndpointNotAllowedError(reason);
  };
}

function openBunWebSocket(
  url: string,
  headers?: Record<string, string>,
): WebSocket {
  if (headers && Object.keys(headers).length > 0) {
    // Bun's WebSocket constructor accepts `{ headers }` as a second argument at runtime.
    return Reflect.construct(WebSocket, [url, { headers }]) as WebSocket;
  }
  return new WebSocket(url);
}

/** Build a guarded HTTP Upgrade probe dialer for `ws://` and `wss://` endpoints. */
export function buildAgentWsUpgradeFetch(
  checkWsDns: WsCheckFn,
  options: WsDialOptions & { rejectRedirects?: boolean } = {},
): (wsUrl: string, init?: RequestInit) => Promise<Response> {
  const doFetch = options.fetchImpl ?? fetch;
  const rejectRedirects = options.rejectRedirects ?? true;
  const refuse = makeRefuser(options.onRefusal);
  const wsCheckOpts = {
    ...(options.allowPrivateHosts !== undefined
      ? { allowPrivateHosts: options.allowPrivateHosts }
      : {}),
    ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
    ...(options.thisMachineHost
      ? { thisMachineHost: options.thisMachineHost }
      : {}),
    ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
  };

  const toHttpUrl = (wsUrl: string): string => {
    const parsed = new URL(wsUrl);
    parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
    return parsed.toString();
  };

  const toWsUrl = (location: string, baseWsUrl: string): string => {
    const resolved = new URL(location, toHttpUrl(baseWsUrl));
    if (resolved.protocol === "http:") resolved.protocol = "ws:";
    else if (resolved.protocol === "https:") resolved.protocol = "wss:";
    return resolved.toString();
  };

  return async function guardedWsUpgrade(wsUrl: string, init?: RequestInit) {
    const initial = await checkWsDns(wsUrl, wsCheckOpts);
    if (!initial.allowed) {
      throw refuse(
        wsUrl,
        `${NOT_DIALLED}${wsUrl}: ${initial.reason.charAt(0).toLowerCase()}${initial.reason.slice(1)}`,
      );
    }

    const origin = initial.url;
    let current = initial;
    let carried = init;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await doFetch(toHttpUrl(current.dialUrl), {
        ...carried,
        redirect: "manual",
      });
      if (!REDIRECT_STATUSES.has(response.status)) return response;

      const location = response.headers.get("location");
      if (!location) {
        if (rejectRedirects) {
          throw refuse(
            current.url,
            `WebSocket upgrade received HTTP ${response.status} redirect, which this deployment refuses.`,
          );
        }
        return response;
      }
      if (rejectRedirects) {
        throw refuse(
          location,
          `WebSocket upgrade redirected to ${location}, and this deployment refuses WebSocket redirects.`,
        );
      }

      let nextWs: string;
      try {
        nextWs = toWsUrl(location, current.url);
      } catch {
        throw refuse(
          location,
          `WebSocket upgrade redirected to a malformed Location header (${location}), so this deployment will not follow it.`,
        );
      }
      const nextChecked = await checkWsDns(nextWs, wsCheckOpts);
      if (!nextChecked.allowed) {
        throw refuse(
          nextWs,
          `WebSocket upgrade redirected to ${nextWs}, and ${nextChecked.reason.charAt(0).toLowerCase()}${nextChecked.reason.slice(1)}`,
        );
      }
      if (!sameCredentialScope(origin, nextChecked.url)) {
        try {
          carried = withoutCredentials(carried);
        } catch (error) {
          throw refuse(
            nextChecked.url,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      current = nextChecked;
    }

    throw refuse(
      current.url,
      `WebSocket upgrade redirected more than ${MAX_REDIRECTS} times without arriving anywhere.`,
    );
  };
}

/** Build an SSRF + async-DNS guarded WebSocket factory for remote agent gateways. */
export function buildAgentWebSocketFactory(
  checkWsDns: WsCheckFn,
  options: AgentWebSocketFactoryOptions = {},
): (url: string, headers?: Record<string, string>) => Promise<WebSocket> {
  const refuse = makeRefuser(options.onRefusal);
  const wsCheckOpts = {
    ...(options.allowPrivateHosts !== undefined
      ? { allowPrivateHosts: options.allowPrivateHosts }
      : {}),
    ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
    ...(options.thisMachineHost
      ? { thisMachineHost: options.thisMachineHost }
      : {}),
    ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
  };
  const upgradePreflight = buildAgentWsUpgradeFetch(checkWsDns, {
    ...wsCheckOpts,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.onRefusal ? { onRefusal: options.onRefusal } : {}),
    rejectRedirects: true,
  });

  return async function guardedCreateWebSocket(
    wsUrl: string,
    headers?: Record<string, string>,
  ): Promise<WebSocket> {
    const verdict = await checkWsDns(wsUrl, wsCheckOpts);
    if (!verdict.allowed) {
      throw refuse(
        wsUrl,
        `${NOT_DIALLED}${wsUrl}: ${verdict.reason.charAt(0).toLowerCase()}${verdict.reason.slice(1)}`,
      );
    }

    try {
      const preflightRes = await upgradePreflight(wsUrl, {
        method: "GET",
        signal: AbortSignal.timeout(5_000),
      });
      await preflightRes.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (error instanceof EndpointNotAllowedError) throw error;
    }

    if (options.createWebSocketImpl) {
      return options.createWebSocketImpl(verdict.dialUrl, headers);
    }
    return openBunWebSocket(verdict.dialUrl, headers);
  };
}
