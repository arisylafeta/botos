/**
 * Pure Layer 0 network egress policy rules and matcher shared by `agent-computer`
 * and `server` so navigation pre-checks and proxy enforcement never diverge.
 */
export type EgressRule =
  | { type: "domain"; value: string; ports?: string }
  | { type: "cidr"; value: string; ports?: string };
export type EgressMode =
  | "allow_all"
  | "defaults_plus_allowlist"
  | "allowlist_only"
  | "deny_all";
export type EgressPolicy = { mode: EgressMode; rules: EgressRule[] };
export type EgressDecision = { allowed: boolean; reason: string };
export type EgressAudience = "bot" | "person" | "anyone";

export const EGRESS_MODES: readonly EgressMode[] = [
  "allow_all",
  "defaults_plus_allowlist",
  "allowlist_only",
  "deny_all",
];
export const DEFAULT_EGRESS_DESTINATIONS: readonly string[] = [
  "github.com",
  "githubusercontent.com",
  "ghcr.io",
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "crates.io",
  "static.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "deb.debian.org",
  "security.debian.org",
  "archive.ubuntu.com",
  "security.ubuntu.com",
  "registry-1.docker.io",
  "auth.docker.io",
  "production.cloudflare.docker.com",
];

const DOMAIN_RE =
  /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const PORTS_RE = /^\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*$/;
const OCTET_RE = /^(?:0|[1-9]\d{0,2})$/;
const HEX16_RE = /^[0-9a-fA-F]{1,4}$/;

export const normalizeEgressHost = (host: string): string =>
  host
    .trim()
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "");

function parseIpv4(input: string): bigint | null {
  const parts = input.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!OCTET_RE.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function parseIpv6Groups(raw: readonly string[]): number[] | null {
  const out: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (!p) return null;
    if (p.includes(".")) {
      const v4 = i === raw.length - 1 ? parseIpv4(p) : null;
      if (v4 === null) return null;
      out.push(Number((v4 >> 16n) & 0xffffn), Number(v4 & 0xffffn));
    } else if (HEX16_RE.test(p)) out.push(Number.parseInt(p, 16));
    else return null;
  }
  return out;
}

function parseIpv6(input: string): bigint | null {
  if (!input || input.includes("%") || !input.includes(":")) return null;
  const halves = input.split("::");
  if (halves.length > 2) return null;
  const parseSide = (s: string | undefined) =>
    s ? parseIpv6Groups(s.split(":")) : [];
  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : null;
  if (!left || (halves.length === 2 && !right)) return null;
  const gap = right === null ? 0 : 8 - left.length - right.length;
  if (right === null ? left.length !== 8 : gap < 1) return null;
  const groups = right
    ? [...left, ...Array<number>(gap).fill(0), ...right]
    : left;
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(g), 0n);
}

export const ipVersion = (address: string): 0 | 4 | 6 =>
  parseIpv4(address) !== null ? 4 : parseIpv6(address) !== null ? 6 : 0;

const inSubnet = (net: bigint, prefix: number, bits: 32 | 128, ip: bigint) =>
  prefix === 0 || net >> BigInt(bits - prefix) === ip >> BigInt(bits - prefix);

function parseCidr(
  value: string,
): { address: bigint; prefix: number; family: "ipv4" | "ipv6" } | null {
  const [addr = "", prefixText, ...rest] = value.trim().split("/");
  if (rest.length > 0 || addr.includes("%")) return null;
  if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return null;
  const v4 = parseIpv4(addr);
  if (v4 !== null) {
    const p = prefixText === undefined ? 32 : Number(prefixText);
    return p <= 32 ? { address: v4, prefix: p, family: "ipv4" } : null;
  }
  const v6 = parseIpv6(addr);
  const p = prefixText === undefined ? 128 : Number(prefixText);
  return v6 !== null && p <= 128
    ? { address: v6, prefix: p, family: "ipv6" }
    : null;
}

const portsMatch = (spec: string | undefined, port: number): boolean =>
  !spec?.trim() ||
  spec.split(",").some((part) => {
    const [low, high] = part.split("-").map(Number);
    return (
      low !== undefined &&
      (high === undefined ? port === low : port >= low && port <= high)
    );
  });

function portsOf(
  raw: unknown,
): { ok: true; ports?: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) return { ok: true };
  const ports = raw.replaceAll(" ", "");
  return PORTS_RE.test(ports)
    ? { ok: true, ports }
    : {
        ok: false,
        error: `"${raw}" is not a port list such as 443 or 5432,8000-8100.`,
      };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isEgressMode = (v: unknown): v is EgressMode =>
  v === "allow_all" ||
  v === "defaults_plus_allowlist" ||
  v === "allowlist_only" ||
  v === "deny_all";

export function parseEgressRules(
  input: unknown,
): { ok: true; rules: EgressRule[] } | { ok: false; error: string } {
  if (!Array.isArray(input))
    return { ok: false, error: "rules must be a list." };
  const rules: EgressRule[] = [];
  for (const [index, raw] of input.entries()) {
    if (!isRecord(raw))
      return { ok: false, error: `Rule ${index + 1} is not an object.` };
    const ports = portsOf(raw.ports);
    if (raw.type === "domain" && typeof raw.value === "string") {
      const value = normalizeEgressHost(raw.value);
      if (!DOMAIN_RE.test(value))
        return { ok: false, error: `"${raw.value}" is not a domain.` };
      if (!ports.ok) return ports;
      rules.push({
        type: "domain",
        value,
        ...(ports.ports ? { ports: ports.ports } : {}),
      });
    } else if (raw.type === "cidr" && typeof raw.value === "string") {
      if (!parseCidr(raw.value))
        return {
          ok: false,
          error: `"${raw.value}" is not an IP address or range such as 10.0.0.0/8.`,
        };
      if (!ports.ok) return ports;
      rules.push({
        type: "cidr",
        value: raw.value.trim(),
        ...(ports.ports ? { ports: ports.ports } : {}),
      });
    } else {
      return {
        ok: false,
        error: `Rule ${index + 1} must be { type: "domain", value, ports? } or { type: "cidr", value, ports? }.`,
      };
    }
  }
  return { ok: true, rules };
}

export function parseEgressPolicy(
  input: unknown,
): { ok: true; policy: EgressPolicy } | { ok: false; error: string } {
  if (!isRecord(input) || !isEgressMode(input.mode))
    return {
      ok: false,
      error: `mode must be one of ${EGRESS_MODES.join(", ")}.`,
    };
  const rules = parseEgressRules(input.rules ?? []);
  return rules.ok
    ? { ok: true, policy: { mode: input.mode, rules: rules.rules } }
    : rules;
}

const domainMatches = (pattern: string, host: string): boolean =>
  pattern.startsWith("*.")
    ? host.endsWith(pattern.slice(1))
    : host === pattern || host.endsWith(`.${pattern}`);

function addressMatches(
  rule: EgressRule,
  address: string,
  port: number,
): boolean {
  if (rule.type !== "cidr" || !portsMatch(rule.ports, port)) return false;
  const cidr = parseCidr(rule.value);
  if (!cidr) return false;
  const ip = cidr.family === "ipv4" ? parseIpv4(address) : parseIpv6(address);
  return (
    ip !== null &&
    inSubnet(cidr.address, cidr.prefix, cidr.family === "ipv4" ? 32 : 128, ip)
  );
}

const DENIED_V4: readonly [bigint, number][] = [
  [(169n << 24n) | (254n << 16n), 16],
  [(100n << 24n) | (100n << 16n) | (100n << 8n) | 200n, 32],
];
const DENIED_V6: readonly [bigint, number][] = [
  [0xfe80n << 112n, 10],
  [(0xfd00n << 112n) | (0x0ec2n << 96n) | 0x0254n, 128],
  [(0xfd20n << 112n) | (0x00cen << 96n) | 0x0254n, 128],
];

export function isAlwaysDenied(addressInput: string): boolean {
  const addr = normalizeEgressHost(addressInput);
  const v4 = parseIpv4(addr);
  if (v4 !== null) return DENIED_V4.some(([n, p]) => inSubnet(n, p, 32, v4));
  const v6 = parseIpv6(addr);
  if (v6 === null) return false;
  if (
    inSubnet(0xffffn << 32n, 96, 128, v6) ||
    inSubnet((0x0064n << 112n) | (0xff9bn << 96n), 96, 128, v6)
  )
    return DENIED_V4.some(([n, p]) => inSubnet(n, p, 32, v6 & 0xffff_ffffn));
  return DENIED_V6.some(([n, p]) => inSubnet(n, p, 128, v6));
}

export const EGRESS_REFUSALS = {
  alwaysDenied: {
    bot: (h: string) =>
      `${h} is a cloud metadata or link-local address, which no Bot may reach.`,
    person: (h: string) =>
      `This browser never opens ${h}: it is a cloud metadata or link-local address, not a website.`,
    anyone: (h: string) =>
      `${h} is a cloud metadata or link-local address, which Supabots never opens.`,
  },
  off: {
    bot: "Network access is turned off for this Bot's computer.",
    person: "Network access is turned off for this browser.",
    anyone: "Network access is turned off here.",
  },
  notAllowed: {
    bot: (w: string) => `${w} is not on this deployment's network allowlist.`,
    person: (w: string) => `This browser may not open ${w}.`,
    anyone: (w: string) =>
      `${w} is not on this deployment's network allowlist.`,
  },
  unresolved: {
    bot: (h: string) => `${h} could not be resolved.`,
    person: (h: string) => `${h} could not be found.`,
    anyone: (h: string) => `${h} could not be resolved.`,
  },
  noPolicy: {
    bot: "No network policy has reached this computer yet, so nothing may leave it.",
    person: "This browser cannot reach the network yet. Try again in a moment.",
    anyone:
      "No network policy has reached this computer yet, so nothing may leave it.",
  },
} as const;

const hostPort = (host: string, port: number) =>
  `${ipVersion(host) === 6 ? `[${host}]` : host}:${port}`;

export function egressDecision(
  policy: EgressPolicy,
  hostInput: string,
  port: number,
  resolved: readonly string[] = [],
  audience: EgressAudience = "bot",
): EgressDecision {
  const host = normalizeEgressHost(hostInput);
  if ([host, ...resolved].some(isAlwaysDenied))
    return {
      allowed: false,
      reason: EGRESS_REFUSALS.alwaysDenied[audience](host),
    };
  if (policy.mode === "allow_all")
    return {
      allowed: true,
      reason: "The network policy allows all destinations.",
    };
  if (policy.mode === "deny_all")
    return { allowed: false, reason: EGRESS_REFUSALS.off[audience] };
  const domains: { value: string; ports?: string }[] = [
    ...(policy.mode === "defaults_plus_allowlist"
      ? DEFAULT_EGRESS_DESTINATIONS.map((value) => ({ value }))
      : []),
    ...policy.rules.flatMap((r) => (r.type === "domain" ? [r] : [])),
  ];
  const version = ipVersion(host);
  if (
    version === 0 &&
    domains.some(
      (r) => domainMatches(r.value, host) && portsMatch(r.ports, port),
    )
  )
    return { allowed: true, reason: `${host} is on the allowlist.` };
  const addresses = version !== 0 ? [host] : [...resolved];
  if (
    addresses.length > 0 &&
    addresses.every((a) => policy.rules.some((r) => addressMatches(r, a, port)))
  )
    return {
      allowed: true,
      reason: `${hostPort(host, port)} is inside an allowed range.`,
    };
  return {
    allowed: false,
    reason: EGRESS_REFUSALS.notAllowed[audience](hostPort(host, port)),
  };
}

export const needsResolution = (policy: EgressPolicy, host: string): boolean =>
  ipVersion(normalizeEgressHost(host)) === 0 &&
  policy.mode !== "allow_all" &&
  policy.mode !== "deny_all" &&
  policy.rules.some((r) => r.type === "cidr");
