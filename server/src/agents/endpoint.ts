/**
 * External agent endpoint validation & SSRF-hardened HTTP/WebSocket dialers.
 *
 * Delegates all IP-range, metadata, and async DNS checks to `server/src/net/safe-fetch.ts`,
 * cross-origin credential scrubbing to `server/src/net/credential-scrub.ts`, and WebSocket
 * upgrade/factory plumbing to `server/src/net/ws-dial.ts`.
 */
import { isLoopbackHost } from "@openbot/shared/this-machine";
import { checkNavigationTarget } from "../computer/target";
import {
  crossOriginRedirectRefusalReason,
  EndpointNotAllowedError,
  isEndpointRefusal,
  NOT_DIALLED,
  sameCredentialScope,
  strippedBody,
  withoutCredentials,
} from "../net/credential-scrub";
import {
  assertSafeExternalUrl,
  type DnsLookup,
  isNeverAllowedHostname,
  isPrivateIp,
  SafeFetchRefusedError,
} from "../net/safe-fetch";
import {
  type AgentWebSocketFactoryOptions,
  buildAgentWebSocketFactory,
  buildAgentWsUpgradeFetch,
  type WsEndpointDnsVerdict,
} from "../net/ws-dial";

export {
  type AgentWebSocketFactoryOptions,
  type DnsLookup,
  EndpointNotAllowedError,
  isEndpointRefusal,
  isPrivateIp,
  strippedBody,
  type WsEndpointDnsVerdict,
};

const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type EndpointVerdict =
  | { allowed: true; url: string }
  | { allowed: false; reason: string };

export type EndpointCheckOptions = {
  allowPrivateHosts?: boolean;
  allowedHosts?: ReadonlySet<string>;
};

export type DnsEndpointCheckOptions = EndpointCheckOptions & {
  dnsLookup?: DnsLookup;
};

export type AgentFetchOptions = {
  allowPrivateHosts?: boolean;
  allowedHosts?: ReadonlySet<string>;
  thisMachineHost?: string;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookup;
  onRefusal?: (refusal: { address: string; reason: string }) => void;
};

function namedAsAllowed(
  raw: string,
  allowedHosts: ReadonlySet<string> | undefined,
): boolean {
  if (!allowedHosts || allowedHosts.size === 0) return false;
  if (!checkNavigationTarget(raw, { allowPrivateHosts: true }).allowed) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const hostname = url.hostname.toLowerCase();
  const host = url.port ? `${hostname}:${url.port}` : hostname;
  return allowedHosts.has(host) || allowedHosts.has(hostname);
}

/** Check an agent endpoint synchronously (scheme + static host / IP rules). */
export function checkAgentEndpoint(
  raw: unknown,
  options: EndpointCheckOptions = {},
): EndpointVerdict {
  if (typeof raw !== "string" || !raw.trim()) {
    return { allowed: false, reason: "An agent needs a web address." };
  }

  const trimmed = raw.trim();
  const verdict = checkNavigationTarget(trimmed, options);
  if (!verdict.allowed && namedAsAllowed(trimmed, options.allowedHosts)) {
    return { allowed: true, url: new URL(trimmed).toString() };
  }
  if (!verdict.allowed) {
    return {
      allowed: false,
      reason: verdict.reason
        .replace(
          /the Bot can never open it\.|the Bot can't open it\./,
          "an agent may not live there.",
        )
        .replace(
          /Supabots' own cloud keys/g,
          "this server's cloud metadata service",
        )
        .replace(/Supabots' own network/g, "this server's private network"),
    };
  }

  return { allowed: true, url: verdict.url };
}

function mapSafeFetchRefusal(
  bareHost: string,
  error: SafeFetchRefusedError,
): string {
  switch (error.code) {
    case "metadata_host":
      return `"${bareHost}" resolves to a cloud metadata address, so an agent may not live there.`;
    case "private_ip":
    case "private_host":
      return `"${bareHost}" resolves to a private network address, so an agent may not live there.`;
    case "dns_failed":
    case "dns_empty":
      return `Could not resolve "${bareHost}", so an agent may not live there.`;
    default:
      return error.message;
  }
}

/** Check an agent endpoint with async DNS resolution via canonical `assertSafeExternalUrl`. */
export async function checkAgentEndpointDns(
  raw: unknown,
  options: DnsEndpointCheckOptions = {},
): Promise<EndpointVerdict> {
  const staticVerdict = checkAgentEndpoint(raw, options);
  if (!staticVerdict.allowed) return staticVerdict;

  const bareHost = new URL(staticVerdict.url).hostname
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/^\[|\]$/g, "");
  try {
    await assertSafeExternalUrl(staticVerdict.url, {
      allowPrivateHosts: options.allowPrivateHosts,
      allowedHosts: options.allowedHosts,
      dnsLookup: options.dnsLookup,
    });
    return staticVerdict;
  } catch (error) {
    if (error instanceof SafeFetchRefusedError) {
      return {
        allowed: false,
        reason: mapSafeFetchRefusal(bareHost, error),
      };
    }
    throw error;
  }
}

/** Check a WebSocket agent endpoint (`ws:` -> `http:`, `wss:` -> `https:`) synchronously. */
export function checkAgentWsEndpoint(
  raw: unknown,
  options: EndpointCheckOptions = {},
): EndpointVerdict {
  if (typeof raw !== "string" || !raw.trim()) {
    return { allowed: false, reason: "An agent needs a WebSocket address." };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { allowed: false, reason: "That is not a WebSocket address." };
  }

  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return {
      allowed: false,
      reason: `Only ws or wss WebSocket addresses are allowed, and that one is ${parsed.protocol.replace(":", "")}.`,
    };
  }

  const originalProtocol = parsed.protocol;
  const httpEquivalent = new URL(parsed.toString());
  httpEquivalent.protocol = originalProtocol === "wss:" ? "https:" : "http:";

  const verdict = checkAgentEndpoint(httpEquivalent.toString(), options);
  if (!verdict.allowed) return verdict;

  const restored = new URL(verdict.url);
  restored.protocol = originalProtocol;
  return { allowed: true, url: restored.toString() };
}

/** Rewrite loopback hosts for container-to-host dialling (`http(s)` and `ws(s)`). */
export function onThisMachine(
  address: string,
  thisMachineHost: string | undefined,
): string {
  if (!thisMachineHost) return address;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return address;
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (!isLoopbackHost(host) && !host.endsWith(".localhost")) return address;
  url.hostname = thisMachineHost;
  return url.toString();
}

async function verifyRewrittenDialTarget(
  dialUrl: string,
  options: { dnsLookup?: DnsLookup; requireResolvable: boolean },
): Promise<string | null> {
  const dialHostname = new URL(dialUrl).hostname;
  if (isNeverAllowedHostname(dialHostname)) {
    return `${NOT_DIALLED}${dialUrl}: an agent may not live there.`;
  }
  const httpUrl = new URL(dialUrl);
  if (httpUrl.protocol === "ws:") httpUrl.protocol = "http:";
  else if (httpUrl.protocol === "wss:") httpUrl.protocol = "https:";

  try {
    await assertSafeExternalUrl(httpUrl, {
      allowPrivateHosts: true,
      dnsLookup: options.dnsLookup,
    });
    return null;
  } catch (error) {
    if (error instanceof SafeFetchRefusedError) {
      if (error.code === "metadata_host") {
        return `${NOT_DIALLED}${dialUrl}: an agent may not live there.`;
      }
      if (
        options.requireResolvable &&
        (error.code === "dns_failed" || error.code === "dns_empty")
      ) {
        const bare = dialHostname
          .toLowerCase()
          .replace(/\.+$/, "")
          .replace(/^\[|\]$/g, "");
        return `Could not resolve "${bare}", so an agent may not live there.`;
      }
    }
    return null;
  }
}

/** Async DNS-resolving WebSocket endpoint check with `onThisMachine` loopback rewrite. */
export async function checkAgentWsEndpointDns(
  raw: unknown,
  options: DnsEndpointCheckOptions & { thisMachineHost?: string } = {},
): Promise<WsEndpointDnsVerdict> {
  const staticVerdict = checkAgentWsEndpoint(raw, options);
  if (!staticVerdict.allowed) return staticVerdict;

  const originalProtocol = new URL(staticVerdict.url).protocol;
  const httpEquivalent = new URL(staticVerdict.url);
  httpEquivalent.protocol = originalProtocol === "wss:" ? "https:" : "http:";

  const dnsVerdict = await checkAgentEndpointDns(
    httpEquivalent.toString(),
    options,
  );
  if (!dnsVerdict.allowed) return dnsVerdict;

  const restored = new URL(dnsVerdict.url);
  restored.protocol = originalProtocol;
  const canonicalUrl = restored.toString();
  const dialUrl = onThisMachine(canonicalUrl, options.thisMachineHost);

  if (
    dialUrl !== canonicalUrl ||
    isNeverAllowedHostname(new URL(dialUrl).hostname)
  ) {
    const refusal = await verifyRewrittenDialTarget(dialUrl, {
      dnsLookup: options.dnsLookup,
      requireResolvable: dialUrl !== canonicalUrl,
    });
    if (refusal) return { allowed: false, reason: refusal };
  }

  return { allowed: true, url: canonicalUrl, dialUrl };
}

/**
 * `fetch`, with static + async DNS SSRF checks on the initial address and every redirect hop,
 * plus cross-origin credential and callback-body stripping.
 */
export function createAgentFetch(
  options: AgentFetchOptions = {},
): (url: string, init?: RequestInit) => Promise<Response> {
  const doFetch = options.fetchImpl ?? fetch;
  const refuse = (address: string, reason: string) => {
    try {
      options.onRefusal?.({ address, reason });
    } catch {
      // A throwing reporter must never turn a refusal into a dialled request.
    }
    return new EndpointNotAllowedError(reason);
  };
  const checkDns = (address: string) =>
    checkAgentEndpointDns(address, {
      ...(options.allowPrivateHosts !== undefined
        ? { allowPrivateHosts: options.allowPrivateHosts }
        : {}),
      ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
      ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
    });

  return async function guardedFetch(url: string, init?: RequestInit) {
    const stored = await checkDns(url);
    if (!stored.allowed) {
      throw refuse(
        url,
        `${NOT_DIALLED}${url}: ${stored.reason.charAt(0).toLowerCase()}${stored.reason.slice(1)}`,
      );
    }

    const origin = stored.url;
    let target = stored.url;
    let carried = init;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const dialled = onThisMachine(target, options.thisMachineHost);
      if (
        dialled !== target ||
        isNeverAllowedHostname(new URL(dialled).hostname)
      ) {
        const refusal = await verifyRewrittenDialTarget(dialled, {
          dnsLookup: options.dnsLookup,
          requireResolvable: false,
        });
        if (refusal) throw refuse(dialled, refusal);
      }

      const response = await doFetch(dialled, {
        ...carried,
        redirect: "manual",
      });
      if (!REDIRECT_STATUSES.has(response.status)) return response;

      const location = response.headers.get("location");
      if (!location) return response;

      let next: string;
      try {
        next = new URL(location, target).toString();
      } catch {
        throw refuse(
          location,
          `That address redirected to a malformed Location header (${location}), so this deployment will not follow it.`,
        );
      }
      const verdict = await checkDns(next);
      if (!verdict.allowed) {
        throw refuse(
          next,
          `That address redirected to ${next}, and ${verdict.reason.charAt(0).toLowerCase()}${verdict.reason.slice(1)}`,
        );
      }
      if (!sameCredentialScope(origin, verdict.url)) {
        const refusalReason = crossOriginRedirectRefusalReason(carried);
        if (refusalReason) throw refuse(verdict.url, refusalReason);
        try {
          carried = withoutCredentials(carried);
        } catch (error) {
          throw refuse(
            verdict.url,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      target = verdict.url;
    }

    throw refuse(
      target,
      `That address redirected more than ${MAX_REDIRECTS} times without arriving anywhere.`,
    );
  };
}

/** Guarded HTTP Upgrade probe dialer for `ws://` and `wss://` agent gateways. */
export function createAgentWsUpgradeFetch(
  options: AgentFetchOptions & { rejectRedirects?: boolean } = {},
): (wsUrl: string, init?: RequestInit) => Promise<Response> {
  return buildAgentWsUpgradeFetch(checkAgentWsEndpointDns, options);
}

/** SSRF + async-DNS guarded WebSocket factory for remote agent gateways (`ws://` / `wss://`). */
export function createAgentWebSocketFactory(
  options: AgentWebSocketFactoryOptions = {},
): (url: string, headers?: Record<string, string>) => Promise<WebSocket> {
  return buildAgentWebSocketFactory(checkAgentWsEndpointDns, options);
}
