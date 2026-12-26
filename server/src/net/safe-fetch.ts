/**
 * Canonical fail-closed SSRF validator and HTTP dialer (`server/src/net/safe-fetch.ts`).
 *
 * SOLE module defining IP-range SSRF classification (`isPrivateIp`).
 * Cloud metadata endpoints are refused unconditionally before `allowPrivateHosts` or
 * `allowedHosts`; every redirect hop is re-validated via async DNS; unparseable inputs fail closed.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

declare const SAFE_URL_BRAND: unique symbol;
export type SafeExternalUrl = URL & { readonly [SAFE_URL_BRAND]: true };
export type DnsLookup = (
  hostname: string,
) => Promise<readonly { address: string }[]>;

export interface SafeFetchRefusal {
  readonly url: string;
  readonly host: string;
  readonly resolvedIp?: string;
  readonly code: string;
}

export interface SafeFetchOptions {
  readonly allowPrivateHosts?: boolean;
  readonly allowedHosts?: readonly string[] | ReadonlySet<string>;
  readonly allowedProtocols?: readonly string[];
  readonly maxRedirects?: number;
  readonly timeoutMs?: number;
  readonly dnsLookup?: DnsLookup;
  readonly fetchImpl?: typeof fetch;
  readonly onRefused?: (reason: SafeFetchRefusal) => void;
}

export class SafeFetchRefusedError extends Error {
  readonly code: string;
  readonly url: string;
  readonly host: string;
  readonly resolvedIp?: string;

  constructor(message: string, refusal: SafeFetchRefusal) {
    super(message);
    this.name = "SafeFetchRefusedError";
    this.code = refusal.code;
    this.url = refusal.url;
    this.host = refusal.host;
    this.resolvedIp = refusal.resolvedIp;
  }
}

const DEFAULT_PROTOCOLS = new Set(["http:", "https:"]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CROSS_ORIGIN_STRIP_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
]);
const NEVER_ALLOWED_HOSTNAMES = new Set([
  "169.254.169.254",
  "169.254.170.2",
  "100.100.100.200",
  "metadata.google.internal",
  "metadata.goog",
  "fd00:ec2::254",
]);

const defaultDnsLookup: DnsLookup = (host) =>
  lookup(host, { all: true, verbatim: true });

const stripBrackets = (host: string): string =>
  host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;

function expandIpv6Groups(canonical: string): number[] | null {
  const halves = canonical.split("::");
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const seg of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/i.test(seg)) return null;
      out.push(Number.parseInt(seg, 16));
    }
    return out;
  };
  const head = parsePart(halves[0] ?? "");
  const tail = halves.length === 2 ? parsePart(halves[1] ?? "") : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  return missing < 0
    ? null
    : [...head, ...Array<number>(missing).fill(0), ...tail];
}

function unwrapEmbeddedIpv4(groups: number[]): string | null {
  const [a, b, c, d, e, f, hi = 0, lo = 0] = groups;
  const zeros = a === 0 && b === 0 && c === 0 && d === 0 && e === 0;
  const mapped = zeros && f === 0xffff;
  const compat = zeros && f === 0;
  const nat64 =
    a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0;
  if (!mapped && !compat && !nat64) return null;
  if (compat && hi >> 8 === 0) return null;
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** Canonicalise hostname/IP: lowercase, strip trailing dots/brackets, unwrap embedded IPv4. */
export function canonicalHostname(hostname: string): string {
  const bare = stripBrackets(hostname.trim().toLowerCase().replace(/\.+$/, ""));
  if (!bare.includes(":")) return bare;
  let normalized = bare;
  try {
    normalized = stripBrackets(
      new URL(`http://[${bare}]/`).hostname,
    ).toLowerCase();
  } catch {
    return bare;
  }
  const groups = expandIpv6Groups(normalized);
  return groups ? (unwrapEmbeddedIpv4(groups) ?? normalized) : normalized;
}

export const isNeverAllowedHostname = (hostname: string): boolean =>
  NEVER_ALLOWED_HOSTNAMES.has(canonicalHostname(hostname));

export const isLocalhostHostname = (hostname: string): boolean => {
  const canonical = canonicalHostname(hostname);
  return canonical === "localhost" || canonical.endsWith(".localhost");
};

export function isMetadataAddress(address: string): boolean {
  const trimmed = address.trim();
  if (!trimmed || isNeverAllowedHostname(trimmed)) return true;
  const bare = stripBrackets(trimmed);
  if (!bare.includes(":")) return false;
  try {
    return isNeverAllowedHostname(new URL(`http://[${bare}]/`).hostname);
  } catch {
    return true;
  }
}

/** Fail-closed non-public IP check (IPv4 RFC1918/CGNAT/0.0.0.0/8/link-local/multicast, IPv6 ULA/LL/multicast/embedded). */
export function isPrivateIp(address: string): boolean {
  const bare = stripBrackets(address.trim());
  const family = isIP(bare);
  if (family === 4) {
    const [a, b] = bare.split(".").map(Number);
    if (a === undefined || b === undefined) return true;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (family === 6) {
    let normalizedHost: string;
    try {
      normalizedHost = new URL(`http://[${bare}]/`).hostname;
    } catch {
      return true;
    }
    if (isNeverAllowedHostname(normalizedHost)) return true;
    const groups = expandIpv6Groups(
      stripBrackets(normalizedHost).toLowerCase(),
    );
    if (!groups) return true;
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, hi = 0] = groups;
    if ((a | b | c | d | e | f) === 0 && hi >> 8 === 0) {
      return true;
    }
    if (
      (a >= 0xfc00 && a <= 0xfdff) ||
      (a >= 0xfe80 && a <= 0xfebf) ||
      (a >= 0xff00 && a <= 0xffff)
    ) {
      return true;
    }
    const embedded = unwrapEmbeddedIpv4(groups);
    return embedded ? isPrivateIp(embedded) : false;
  }
  return true;
}

function hostIsAllowlisted(
  url: URL,
  allowedHosts: readonly string[] | ReadonlySet<string> | undefined,
): boolean {
  if (!allowedHosts) return false;
  const set = new Set<string>();
  for (const h of allowedHosts) set.add(h.toLowerCase());
  if (set.size === 0) return false;
  const host = url.hostname.toLowerCase();
  const bare = host.replace(/\.+$/, "");
  const p = url.port ? `:${url.port}` : "";
  return (
    set.has(`${host}${p}`) ||
    set.has(host) ||
    set.has(`${bare}${p}`) ||
    set.has(bare)
  );
}

function fail(
  message: string,
  reason: SafeFetchRefusal,
  onRefused?: (reason: SafeFetchRefusal) => void,
): never {
  try {
    onRefused?.(reason);
  } catch {
    // Reporter errors never turn a refusal into an allowed dial.
  }
  throw new SafeFetchRefusedError(message, reason);
}

/** Validate a URL synchronously + via async DNS and brand it as {@link SafeExternalUrl}. */
export async function assertSafeExternalUrl(
  rawUrl: string | URL,
  opts: SafeFetchOptions = {},
): Promise<SafeExternalUrl> {
  const urlText = typeof rawUrl === "string" ? rawUrl.trim() : rawUrl.href;
  let parsed: URL;
  try {
    parsed = rawUrl instanceof URL ? new URL(rawUrl.href) : new URL(urlText);
  } catch {
    fail(
      `Refused invalid external URL: ${urlText}`,
      { url: urlText, host: "", code: "invalid_url" },
      opts.onRefused,
    );
  }

  const protocols = opts.allowedProtocols
    ? new Set(opts.allowedProtocols)
    : DEFAULT_PROTOCOLS;
  if (!protocols.has(parsed.protocol)) {
    fail(
      `Disallowed protocol "${parsed.protocol}" for ${parsed.href}`,
      { url: parsed.href, host: parsed.hostname, code: "disallowed_protocol" },
      opts.onRefused,
    );
  }
  if (isNeverAllowedHostname(parsed.hostname)) {
    fail(
      `Refused cloud metadata host "${parsed.hostname}".`,
      { url: parsed.href, host: parsed.hostname, code: "metadata_host" },
      opts.onRefused,
    );
  }

  const privateOk =
    Boolean(opts.allowPrivateHosts) ||
    hostIsAllowlisted(parsed, opts.allowedHosts);
  const bare = stripBrackets(parsed.hostname.toLowerCase().replace(/\.+$/, ""));
  if (!privateOk && isLocalhostHostname(bare)) {
    fail(
      `Refused localhost target "${parsed.hostname}".`,
      { url: parsed.href, host: parsed.hostname, code: "private_host" },
      opts.onRefused,
    );
  }

  const checkIp = (ip: string): void => {
    if (isMetadataAddress(ip)) {
      fail(
        `Refused cloud metadata address "${ip}".`,
        {
          url: parsed.href,
          host: parsed.hostname,
          resolvedIp: ip,
          code: "metadata_host",
        },
        opts.onRefused,
      );
    }
    if (!privateOk && isPrivateIp(ip)) {
      fail(
        `Refused non-public IP address "${ip}".`,
        {
          url: parsed.href,
          host: parsed.hostname,
          resolvedIp: ip,
          code: "private_ip",
        },
        opts.onRefused,
      );
    }
  };

  if (isIP(bare) !== 0) {
    checkIp(bare);
    return parsed as SafeExternalUrl;
  }

  let records: readonly { address: string }[];
  try {
    records = await (opts.dnsLookup ?? defaultDnsLookup)(bare);
  } catch {
    fail(
      `Could not resolve host "${bare}".`,
      { url: parsed.href, host: parsed.hostname, code: "dns_failed" },
      opts.onRefused,
    );
  }
  if (records.length === 0) {
    fail(
      `Host "${bare}" resolved to no addresses.`,
      { url: parsed.href, host: parsed.hostname, code: "dns_empty" },
      opts.onRefused,
    );
  }
  for (const record of records) checkIp(record.address);
  return parsed as SafeExternalUrl;
}

const sameOriginOrUpgrade = (a: URL, b: URL): boolean =>
  a.hostname === b.hostname &&
  a.port === b.port &&
  (a.protocol === b.protocol ||
    (a.protocol === "http:" && b.protocol === "https:"));

/** Fail-closed HTTP(S) `fetch` that re-validates every redirect hop via async DNS. */
export async function safeFetch(
  url: string | URL,
  init?: RequestInit,
  opts: SafeFetchOptions = {},
): Promise<Response> {
  const doFetch = opts.fetchImpl ?? fetch;
  const maxRedirects = opts.maxRedirects ?? 5;
  const signal =
    opts.timeoutMs !== undefined
      ? init?.signal
        ? AbortSignal.any([AbortSignal.timeout(opts.timeoutMs), init.signal])
        : AbortSignal.timeout(opts.timeoutMs)
      : init?.signal;

  const initial = await assertSafeExternalUrl(url, opts);
  let current = initial;
  let carried = init;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const res = await doFetch(current.toString(), {
      ...carried,
      ...(signal ? { signal } : {}),
      redirect: "manual",
    });
    if (!REDIRECT_STATUSES.has(res.status)) return res;
    const location = res.headers.get("location");
    if (!location) return res;
    if (maxRedirects === 0) {
      fail(
        `Redirects are not allowed for ${current.href}.`,
        { url: location, host: current.hostname, code: "redirect_refused" },
        opts.onRefused,
      );
    }
    if (hop === maxRedirects) {
      fail(
        `Exceeded maximum redirects (${maxRedirects}) for ${current.href}.`,
        {
          url: current.href,
          host: current.hostname,
          code: "too_many_redirects",
        },
        opts.onRefused,
      );
    }
    let nextRaw: URL;
    try {
      nextRaw = new URL(location, current);
    } catch {
      fail(
        `Malformed redirect Location header "${location}".`,
        { url: location, host: current.hostname, code: "invalid_redirect" },
        opts.onRefused,
      );
    }
    const nextSafe = await assertSafeExternalUrl(nextRaw, opts);
    if (!sameOriginOrUpgrade(initial, nextSafe)) {
      const headers = new Headers(carried?.headers);
      for (const name of CROSS_ORIGIN_STRIP_HEADERS) headers.delete(name);
      carried = { ...carried, headers };
    }
    if (res.status === 303) {
      carried = { ...carried, method: "GET", body: undefined };
    }
    current = nextSafe;
  }

  fail(
    `Exceeded maximum redirects (${maxRedirects}).`,
    { url: current.href, host: current.hostname, code: "too_many_redirects" },
    opts.onRefused,
  );
}
