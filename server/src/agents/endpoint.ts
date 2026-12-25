import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isLoopbackHost } from "@openbot/shared/this-machine";
import {
  checkNavigationTarget,
  isNeverAllowedHostname,
} from "../computer/target";

/**
 * Where an external agent lives, and whether we are willing to talk to it.
 *
 * Registering an agent hands us a URL that this server will POST to (or connect over WebSocket)
 * on every single run. That is a server-side request to an address a user chose, which is the
 * textbook shape of SSRF: without both static host checks AND async DNS IP validation,
 * `http://169.254.169.254/` or `http://169.254.169.254.nip.io/` is a registrable "agent" and the
 * runtime will happily fetch cloud credentials on a user's behalf.
 *
 * Ordering is the control. Never-allowed cloud metadata hosts and IPs are refused first, ahead of
 * `allowPrivateHosts` and `allowedHosts`. Private IPs are refused on dial and on every redirect hop
 * whenever `allowPrivateHosts === false` unless the host was explicitly named in `allowedHosts`.
 */

/** Injectable DNS resolver for deterministic unit tests; defaults to `node:dns/promises` `lookup`. */
export type DnsLookup = (
  hostname: string,
) => Promise<readonly { address: string }[]>;

const defaultDnsLookup: DnsLookup = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

function expandIpv6Groups(canonical: string): number[] | null {
  const halves = canonical.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string) =>
    part === ""
      ? []
      : part.split(":").map((group) => Number.parseInt(group, 16));
  const head = parsePart(halves[0] ?? "");
  const tail = halves.length === 2 ? parsePart(halves[1] ?? "") : [];
  if ([...head, ...tail].some((group) => Number.isNaN(group))) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  return [...head, ...Array<number>(missing).fill(0), ...tail];
}

function unwrapEmbeddedIpv4(groups: number[]): string | null {
  const [a, b, c, d, e, f, high = 0, low = 0] = groups;
  const zeros = a === 0 && b === 0 && c === 0 && d === 0 && e === 0;
  const mapped = zeros && f === 0xffff;
  const compatible = zeros && f === 0;
  const nat64 =
    a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0;
  if (!mapped && !compatible && !nat64) return null;
  // `::` and `::1` are handled as IPv6 loopback/unspecified directly.
  if (compatible && high === 0 && low <= 1) return null;
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/**
 * True for any non-public IP address (loopback, RFC1918, link-local / cloud metadata, CGNAT,
 * unspecified, IPv6 unique-local / link-local / non-canonical loopback & unspecified /
 * IPv4-mapped `::ffff:0:0/96` / NAT64 `64:ff9b::/96` / IPv4-compatible `::/96`, or any
 * unparseable address — fail closed).
 */
export function isPrivateIp(address: string): boolean {
  const bare = stripBrackets(address.trim());
  const family = isIP(bare);
  if (family === 4) {
    const parts = bare.split(".").map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true;
    return false;
  }
  if (family === 6) {
    let normalizedHost: string;
    try {
      normalizedHost = new URL(`http://[${bare}]/`).hostname;
    } catch {
      return true;
    }
    if (isNeverAllowedHostname(normalizedHost)) return true;

    const canonical = stripBrackets(normalizedHost).toLowerCase();
    if (canonical === "::" || canonical === "::1") return true;

    const groups = expandIpv6Groups(canonical);
    if (!groups) return true;
    if (groups.every((group) => group === 0)) return true;
    if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) {
      return true;
    }

    const first = groups[0] ?? 0;
    if (first >= 0xfc00 && first <= 0xfdff) return true; // fc00::/7 ULA
    if (first >= 0xfe80 && first <= 0xfebf) return true; // fe80::/10 link-local

    const embedded = unwrapEmbeddedIpv4(groups);
    if (embedded) return isPrivateIp(embedded);
    return false;
  }
  return true;
}

/** True if a resolved IP address maps to a cloud metadata endpoint that may NEVER be dialled. */
function isMetadataAddress(address: string): boolean {
  const bare = stripBrackets(address.trim()).toLowerCase();
  if (isNeverAllowedHostname(bare)) return true;
  if (bare.includes(":")) {
    try {
      const normalized = new URL(`http://[${bare}]/`).hostname;
      if (isNeverAllowedHostname(normalized)) return true;
      const groups = expandIpv6Groups(stripBrackets(normalized).toLowerCase());
      const embedded = groups ? unwrapEmbeddedIpv4(groups) : null;
      if (embedded && isNeverAllowedHostname(embedded)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Is this address one the deployment named, and refused only for being private?
 */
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

export type WsEndpointDnsVerdict =
  | { allowed: true; url: string; dialUrl: string }
  | { allowed: false; reason: string };

/**
 * Check an agent endpoint synchronously (scheme + static host / IP rules).
 */
export function checkAgentEndpoint(
  raw: unknown,
  options: EndpointCheckOptions = {},
): EndpointVerdict {
  if (typeof raw !== "string" || !raw.trim()) {
    return { allowed: false, reason: "An agent needs a web address." };
  }

  const verdict = checkNavigationTarget(raw.trim(), options);
  if (!verdict.allowed && namedAsAllowed(raw.trim(), options.allowedHosts)) {
    return { allowed: true, url: new URL(raw.trim()).toString() };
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

/**
 * Check an agent endpoint with async DNS resolution + `isPrivateIp` rejection.
 *
 * Refuses DNS aliases to cloud metadata (e.g. `169.254.169.254.nip.io`) even when
 * `allowPrivateHosts` is true, and refuses DNS aliases to any private/loopback/link-local IP
 * whenever `allowPrivateHosts === false` unless the host is explicitly named in `allowedHosts`.
 */
export async function checkAgentEndpointDns(
  raw: unknown,
  options: DnsEndpointCheckOptions = {},
): Promise<EndpointVerdict> {
  const staticVerdict = checkAgentEndpoint(raw, options);
  if (!staticVerdict.allowed) return staticVerdict;

  const url = new URL(staticVerdict.url);
  const bareHost = stripBrackets(
    url.hostname.toLowerCase().replace(/\.+$/, ""),
  );
  const privateAllowed =
    Boolean(options.allowPrivateHosts) ||
    namedAsAllowed(staticVerdict.url, options.allowedHosts);

  if (isIP(bareHost) !== 0) {
    if (isMetadataAddress(bareHost)) {
      return {
        allowed: false,
        reason:
          "That address reaches this server's cloud metadata service, so an agent may not live there.",
      };
    }
    if (!privateAllowed && isPrivateIp(bareHost)) {
      return {
        allowed: false,
        reason:
          "That address is inside this server's private network, so an agent may not live there.",
      };
    }
    return staticVerdict;
  }

  const resolve = options.dnsLookup ?? defaultDnsLookup;
  let records: readonly { address: string }[];
  try {
    records = await resolve(bareHost);
  } catch {
    return {
      allowed: false,
      reason: `Could not resolve "${bareHost}", so an agent may not live there.`,
    };
  }

  if (records.length === 0) {
    return {
      allowed: false,
      reason: `Could not resolve "${bareHost}", so an agent may not live there.`,
    };
  }

  for (const record of records) {
    if (isMetadataAddress(record.address)) {
      return {
        allowed: false,
        reason: `"${bareHost}" resolves to a cloud metadata address, so an agent may not live there.`,
      };
    }
    if (!privateAllowed && isPrivateIp(record.address)) {
      return {
        allowed: false,
        reason: `"${bareHost}" resolves to a private network address, so an agent may not live there.`,
      };
    }
  }

  return staticVerdict;
}

/**
 * Check a WebSocket agent endpoint (`ws:` -> `http:`, `wss:` -> `https:`) synchronously.
 */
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

/**
 * Async DNS-resolving WebSocket endpoint check with `onThisMachine` loopback rewrite.
 * Maps `ws:` -> `http:` and `wss:` -> `https:` for SSRF verification, then restores `ws:`/`wss:`.
 */
export async function checkAgentWsEndpointDns(
  raw: unknown,
  options: DnsEndpointCheckOptions & { thisMachineHost?: string } = {},
): Promise<WsEndpointDnsVerdict> {
  const staticVerdict = checkAgentWsEndpoint(raw, options);
  if (!staticVerdict.allowed) return staticVerdict;

  const original = new URL(staticVerdict.url);
  const originalProtocol = original.protocol;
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
  const dialHostname = new URL(dialUrl).hostname;
  if (isNeverAllowedHostname(dialHostname)) {
    return {
      allowed: false,
      reason: `${NOT_DIALLED}${dialUrl}: an agent may not live there.`,
    };
  }
  if (dialUrl !== canonicalUrl) {
    const bareDialHost = stripBrackets(
      dialHostname.toLowerCase().replace(/\.+$/, ""),
    );
    if (isIP(bareDialHost) !== 0) {
      if (isMetadataAddress(bareDialHost)) {
        return {
          allowed: false,
          reason: `${NOT_DIALLED}${dialUrl}: an agent may not live there.`,
        };
      }
    } else {
      const resolve = options.dnsLookup ?? defaultDnsLookup;
      let records: readonly { address: string }[];
      try {
        records = await resolve(bareDialHost);
      } catch {
        return {
          allowed: false,
          reason: `Could not resolve "${bareDialHost}", so an agent may not live there.`,
        };
      }
      if (records.length === 0) {
        return {
          allowed: false,
          reason: `Could not resolve "${bareDialHost}", so an agent may not live there.`,
        };
      }
      if (records.some((record) => isMetadataAddress(record.address))) {
        return {
          allowed: false,
          reason: `${NOT_DIALLED}${dialUrl}: an agent may not live there.`,
        };
      }
    }
  }

  return { allowed: true, url: canonicalUrl, dialUrl };
}

const MAX_REDIRECTS = 3;

/** An address this deployment will not dial, named so the person registering sees which hop. */
export class EndpointNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EndpointNotAllowedError";
  }
}

/** How a refusal of the stored address begins, whoever ends up holding its message. */
const NOT_DIALLED = "This deployment will not dial ";

export function isEndpointRefusal(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "EndpointNotAllowedError" ||
      error.message.startsWith(NOT_DIALLED))
  );
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * The headers an AG-UI / agent POST needs to stay valid. Everything else is stripped on cross-host hops.
 */
const PROTOCOL_HEADERS = new Set(["content-type", "accept"]);

function sameCredentialScope(from: string, to: string): boolean {
  const a = new URL(from);
  const b = new URL(to);
  if (a.hostname !== b.hostname || a.port !== b.port) return false;
  return (
    a.protocol === b.protocol ||
    (a.protocol === "http:" && b.protocol === "https:") ||
    (a.protocol === "ws:" && b.protocol === "wss:")
  );
}

function withoutCredentials(init: RequestInit | undefined): RequestInit {
  const kept = new Headers();
  for (const [name, value] of new Headers(init?.headers)) {
    if (PROTOCOL_HEADERS.has(name.toLowerCase())) kept.set(name, value);
  }
  return { ...init, headers: kept, ...strippedBody(init?.body) };
}

const SAFE_CROSS_ORIGIN_GET_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "cache-control",
  "content-type",
  "if-modified-since",
  "if-none-match",
  "user-agent",
]);

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
  "api-key",
  "x-auth-token",
  "x-supabots-run-assertion",
  "x-a2a-notification-token",
  "x-hook-token",
  "x-callback-token",
]);

const SENSITIVE_NORMALIZED_BODY_KEYS = new Set([
  "accesstoken",
  "apikey",
  "authorization",
  "callbacktoken",
  "clientsecret",
  "credential",
  "credentials",
  "devicekey",
  "ephemeraltoken",
  "hooktoken",
  "idtoken",
  "mcpservers",
  "openbotrun",
  "password",
  "privatekey",
  "pushnotificationconfig",
  "refreshtoken",
  "runassertion",
  "secret",
  "secrets",
  "token",
  "tokens",
  "webhooksecret",
  "xa2anotificationtoken",
  "xsupabotsrunassertion",
]);

const MAX_SCRUB_DEPTH = 32;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_\s]/g, "");
}

function isSensitiveBodyKey(key: string): boolean {
  return SENSITIVE_NORMALIZED_BODY_KEYS.has(normalizeKey(key));
}

function isSensitiveHeaderEntry(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const headerName =
    typeof record.name === "string"
      ? record.name
      : typeof record.key === "string"
        ? record.key
        : null;
  if (!headerName) return false;
  const lower = headerName.trim().toLowerCase();
  return SENSITIVE_HEADER_NAMES.has(lower) || isSensitiveBodyKey(lower);
}

function scrubJsonValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_SCRUB_DEPTH) {
    throw new EndpointNotAllowedError(
      "That address redirected to another host with a deeply nested body, and this deployment will not forward it.",
    );
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      if (isSensitiveHeaderEntry(item)) continue;
      out.push(scrubJsonValue(item, depth + 1));
    }
    return out;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveBodyKey(k)) continue;
      out[k] = scrubJsonValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

function crossOriginRedirectRefusalReason(
  init: RequestInit | undefined,
): string | null {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return "That address redirected to another host on a non-GET request, and this deployment will not forward the run to it.";
  }
  if (init?.body !== undefined && init?.body !== null) {
    return "That address redirected to another host with a request body, and this deployment will not forward it.";
  }
  if (init?.headers) {
    for (const [name] of new Headers(init.headers)) {
      if (!SAFE_CROSS_ORIGIN_GET_HEADERS.has(name.toLowerCase())) {
        return "That address redirected to another host on a credential-bearing request, and this deployment will not forward credentials across origins.";
      }
    }
  }
  return null;
}

/**
 * The body with this deployment's signed run assertions, callback tokens, nested A2A/ACP
 * credentials (`mcpServers`, `pushNotificationConfig`, `authorization`, `token`, `credentials`,
 * `secret`, `apiKey`, `x-supabots-run-assertion`), and hook tokens recursively removed.
 *
 * Non-string bodies and unparseable JSON are refused outright (fail closed).
 */
export function strippedBody(body: BodyInit | null | undefined): {
  body?: BodyInit;
} {
  if (body === null || body === undefined) return {};
  if (typeof body !== "string") {
    throw new EndpointNotAllowedError(
      "That address redirected to another host, and this deployment will not forward the run to it.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new EndpointNotAllowedError(
      "That address redirected to another host, and this deployment will not forward the run to it.",
    );
  }
  if (parsed === null || typeof parsed !== "object") {
    return { body };
  }

  return { body: JSON.stringify(scrubJsonValue(parsed)) };
}

/**
 * Where to dial an address a person gave on their own machine, from a server in a container there.
 * Works identically for `http(s)://` and `ws(s)://` URLs.
 */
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

export type AgentFetchOptions = {
  allowPrivateHosts?: boolean;
  allowedHosts?: ReadonlySet<string>;
  thisMachineHost?: string;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookup;
  onRefusal?: (refusal: { address: string; reason: string }) => void;
};

/**
 * `fetch`, with static + async DNS SSRF checks applied to the stored address AND every redirect hop,
 * and cross-origin credential + callback-body stripping.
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
      const dialHost = new URL(dialled).hostname;
      if (isNeverAllowedHostname(dialHost)) {
        throw refuse(
          dialled,
          `${NOT_DIALLED}${dialled}: an agent may not live there.`,
        );
      }
      if (dialled !== target) {
        const bareDialHost = stripBrackets(
          dialHost.toLowerCase().replace(/\.+$/, ""),
        );
        if (isIP(bareDialHost) !== 0) {
          if (isMetadataAddress(bareDialHost)) {
            throw refuse(
              dialled,
              `${NOT_DIALLED}${dialled}: an agent may not live there.`,
            );
          }
        } else {
          const resolve = options.dnsLookup ?? defaultDnsLookup;
          try {
            const records = await resolve(bareDialHost);
            if (records.some((record) => isMetadataAddress(record.address))) {
              throw refuse(
                dialled,
                `${NOT_DIALLED}${dialled}: an agent may not live there.`,
              );
            }
          } catch (error) {
            if (error instanceof EndpointNotAllowedError) throw error;
          }
        }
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
        if (refusalReason) {
          throw refuse(verdict.url, refusalReason);
        }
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

/**
 * Guarded HTTP Upgrade probe / handshake dialer for `ws://` and `wss://` agent gateways.
 *
 * Validates the initial WS URL via `checkAgentWsEndpointDns` (including `onThisMachine` loopback
 * rewrite), executes with `redirect: "manual"`, and by default REFUSES any `3xx` HTTP Upgrade
 * redirect outright (`rejectRedirects: true`). When `rejectRedirects: false`, every redirect hop
 * is re-checked through `checkAgentWsEndpointDns` and stripped of credentials cross-origin.
 */
export function createAgentWsUpgradeFetch(
  options: AgentFetchOptions & { rejectRedirects?: boolean } = {},
): (wsUrl: string, init?: RequestInit) => Promise<Response> {
  const doFetch = options.fetchImpl ?? fetch;
  const rejectRedirects = options.rejectRedirects ?? true;
  const refuse = (address: string, reason: string) => {
    try {
      options.onRefusal?.({ address, reason });
    } catch {
      // Swallow reporter errors so refusals always hold.
    }
    return new EndpointNotAllowedError(reason);
  };

  const toHttpUrl = (wsUrl: string): string => {
    const parsed = new URL(wsUrl);
    parsed.protocol = parsed.protocol === "wss:" ? "https:" : "http:";
    return parsed.toString();
  };

  const toWsUrl = (location: string, baseWsUrl: string): string => {
    const baseHttp = toHttpUrl(baseWsUrl);
    const resolved = new URL(location, baseHttp);
    if (resolved.protocol === "http:") resolved.protocol = "ws:";
    else if (resolved.protocol === "https:") resolved.protocol = "wss:";
    return resolved.toString();
  };

  return async function guardedWsUpgrade(wsUrl: string, init?: RequestInit) {
    const initial = await checkAgentWsEndpointDns(wsUrl, {
      ...(options.allowPrivateHosts !== undefined
        ? { allowPrivateHosts: options.allowPrivateHosts }
        : {}),
      ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
      ...(options.thisMachineHost
        ? { thisMachineHost: options.thisMachineHost }
        : {}),
      ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
    });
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
      const nextChecked = await checkAgentWsEndpointDns(nextWs, {
        ...(options.allowPrivateHosts !== undefined
          ? { allowPrivateHosts: options.allowPrivateHosts }
          : {}),
        ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
        ...(options.thisMachineHost
          ? { thisMachineHost: options.thisMachineHost }
          : {}),
        ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
      });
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

export type AgentWebSocketFactoryOptions = DnsEndpointCheckOptions & {
  thisMachineHost?: string;
  fetchImpl?: typeof fetch;
  createWebSocketImpl?: (
    url: string,
    headers?: Record<string, string>,
  ) => WebSocket;
  onRefusal?: (refusal: { address: string; reason: string }) => void;
};

type BunWebSocketCtor = new (
  url: string,
  options?: { headers?: Record<string, string> },
) => WebSocket;

/**
 * SSRF + async-DNS guarded WebSocket factory for remote agent gateways (`ws://` / `wss://`).
 *
 * Re-validates the target hostname via `checkAgentWsEndpointDns` (blocking cloud metadata,
 * `169.254.169.254.nip.io`, and private IPs unless explicitly allowed), runs a non-redirecting
 * HTTP Upgrade preflight via `createAgentWsUpgradeFetch({ rejectRedirects: true })` so `3xx`
 * upgrade redirects are rejected BEFORE dialing or sending credentials, and rewrites loopback
 * via `onThisMachine` before opening the underlying WebSocket connection.
 */
export function createAgentWebSocketFactory(
  options: AgentWebSocketFactoryOptions = {},
): (url: string, headers?: Record<string, string>) => Promise<WebSocket> {
  const upgradePreflight = createAgentWsUpgradeFetch({
    ...(options.allowPrivateHosts !== undefined
      ? { allowPrivateHosts: options.allowPrivateHosts }
      : {}),
    ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
    ...(options.thisMachineHost
      ? { thisMachineHost: options.thisMachineHost }
      : {}),
    ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.onRefusal ? { onRefusal: options.onRefusal } : {}),
    rejectRedirects: true,
  });

  return async function guardedCreateWebSocket(
    wsUrl: string,
    headers?: Record<string, string>,
  ): Promise<WebSocket> {
    const verdict = await checkAgentWsEndpointDns(wsUrl, {
      ...(options.allowPrivateHosts !== undefined
        ? { allowPrivateHosts: options.allowPrivateHosts }
        : {}),
      ...(options.allowedHosts ? { allowedHosts: options.allowedHosts } : {}),
      ...(options.thisMachineHost
        ? { thisMachineHost: options.thisMachineHost }
        : {}),
      ...(options.dnsLookup ? { dnsLookup: options.dnsLookup } : {}),
    });
    if (!verdict.allowed) {
      const reason = `${NOT_DIALLED}${wsUrl}: ${verdict.reason.charAt(0).toLowerCase()}${verdict.reason.slice(1)}`;
      try {
        options.onRefusal?.({ address: wsUrl, reason });
      } catch {
        // Never allow reporter errors to turn a refusal into a dialled socket.
      }
      throw new EndpointNotAllowedError(reason);
    }

    // Refuse 3xx HTTP Upgrade redirects before dialing or sending upgrade credentials.
    try {
      const preflightRes = await upgradePreflight(wsUrl, {
        method: "GET",
        signal: AbortSignal.timeout(5_000),
      });
      await preflightRes.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (error instanceof EndpointNotAllowedError) {
        throw error;
      }
      // Some WS-only servers drop plain non-Upgrade HTTP GETs; proceed to WebSocket dial
      // (which itself requires HTTP 101 and does not follow 3xx).
    }

    if (options.createWebSocketImpl) {
      return options.createWebSocketImpl(verdict.dialUrl, headers);
    }
    if (headers && Object.keys(headers).length > 0) {
      const SocketCtor = WebSocket as unknown as BunWebSocketCtor;
      return new SocketCtor(verdict.dialUrl, { headers });
    }
    return new WebSocket(verdict.dialUrl);
  };
}
