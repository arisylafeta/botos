import {
  type EgressPolicy,
  egressDecision,
  parseEgressRules,
} from "@openbot/shared/egress";
import { isConfiguredAdmin } from "../auth/roles";
import type { PolicyContext, PolicyDecision } from "../computer/policy";
import { isAlwaysOn } from "../plugins/personal-defaults";
import { normalizePiProvider } from "../runtime/provider-auth";
import { capabilityRefusal, resolveCapability } from "./capabilities";
import type {
  Capability,
  CapabilityAnswer,
  CapabilityRow,
  EnterpriseSettings,
  Member,
  NetworkPolicyRow,
} from "./capability-types";
import type { EnterpriseStore } from "./settings-store";

export type Snapshot = {
  rows: CapabilityRow[];
  admins: Set<string>;
  groupsByUser: Map<string, string[]>;
  settings: EnterpriseSettings;
  network: NetworkPolicyRow[];
  addressApproved?: ReadonlySet<string>;
  loadedAt: Date;
};

export type EnterpriseSnapshot = Snapshot;

export function normalizedServerAddress(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.protocol}//${url.host.toLowerCase()}${path}`;
}

function addressApprovedServers(
  servers: readonly string[],
  rows: readonly { id: string; url: string }[],
): Set<string> {
  const addresses = new Set(
    servers
      .map(normalizedServerAddress)
      .filter((value): value is string => value !== null),
  );
  if (addresses.size === 0) return new Set();
  return new Set(
    rows
      .filter((row) => {
        const address = normalizedServerAddress(row.url);
        return address !== null && addresses.has(address);
      })
      .map((row) => row.id),
  );
}

function refusal(matched: string, reason: string): PolicyDecision {
  return {
    allowed: false,
    mode: "enforce",
    matched,
    source: "deny",
    forward: false,
    reason,
  };
}

const COMPUTER_INTENTS = new Set([
  "read_file",
  "write_file",
  "list_files",
  "download_file",
  "run_command",
]);

function memberFrom(snapshot: Snapshot, userId: string): Member {
  return {
    role: snapshot.admins.has(userId) ? "admin" : "user",
    groups: snapshot.groupsByUser.get(userId) ?? [],
  };
}

function resolveNetworkPolicy(
  rows: readonly NetworkPolicyRow[],
  member: { groups: readonly string[] },
): EgressPolicy & { from: string } {
  const toPolicy = (row: NetworkPolicyRow): EgressPolicy => {
    const parsed = parseEgressRules(row.rules);
    return parsed.ok
      ? { mode: row.mode, rules: parsed.rules }
      : { mode: "allowlist_only", rules: [] };
  };
  const org = rows.find((row) => row.scopeKind === "organization");
  if (!org?.locked) {
    const group = rows
      .filter(
        (row) =>
          row.scopeKind === "group" && member.groups.includes(row.scopeId),
      )
      .sort((a, b) => a.scopeId.localeCompare(b.scopeId))[0];
    if (group) return { ...toPolicy(group), from: `group:${group.scopeId}` };
  }
  if (org) return { ...toPolicy(org), from: "organization" };
  return { mode: "allow_all", rules: [], from: "none" };
}

export type EnterpriseCheck =
  | { control: "unavailable"; refusal: PolicyDecision }
  | {
      control: "app_allowlist";
      server: string;
      enabled: boolean;
      builtIn: boolean;
      approved: boolean;
      refusal: PolicyDecision | null;
    }
  | {
      control: "capability";
      capability: Capability;
      answer: CapabilityAnswer;
      refusal: PolicyDecision | null;
    }
  | {
      control: "network";
      host: string;
      port: number;
      policy: EgressPolicy & { from: string };
      decision: { allowed: boolean; reason: string } | null;
      refusal: PolicyDecision | null;
    };

export function destinationOf(
  url: string,
): { host: string; port: number } | null {
  try {
    const parsed = new URL(url);
    if (!parsed.hostname) return null;
    return {
      host: parsed.hostname,
      port: Number(parsed.port || (parsed.protocol === "http:" ? 80 : 443)),
    };
  } catch {
    return null;
  }
}

export function* enterpriseChecks(
  snapshot: Snapshot | undefined,
  context: PolicyContext,
): Generator<EnterpriseCheck> {
  if (!snapshot) {
    yield {
      control: "unavailable",
      refusal: refusal(
        "enterprise:unavailable",
        "This deployment's enterprise controls have not loaded yet, so the action was refused.",
      ),
    };
    return;
  }
  const member = memberFrom(snapshot, context.actor.id);
  const needed: Capability[] = ["useBots"];

  if (context.mcp?.server) {
    const allowlist = snapshot.settings.mcpAllowlist;
    const builtIn = isAlwaysOn(context.mcp.server);
    const approved =
      allowlist.servers.includes(context.mcp.server) ||
      (snapshot.addressApproved?.has(context.mcp.server) ?? false);
    yield {
      control: "app_allowlist",
      server: context.mcp.server,
      enabled: allowlist.enabled,
      builtIn,
      approved,
      refusal:
        allowlist.enabled && !builtIn && !approved
          ? refusal(
              "mcp_allowlist",
              `The MCP server "${context.mcp.server}" is not on this deployment's approved list, so ${context.mcp.tool} was not called.`,
            )
          : null,
    };
  } else if (context.tool.name.startsWith("computer_")) {
    needed.push(
      context.intent && COMPUTER_INTENTS.has(context.intent)
        ? "cloudComputer"
        : "cloudBrowser",
    );
    if (context.intent === "navigate") needed.push("cloudNetwork");
  }

  for (const capability of needed) {
    const answer = resolveCapability(snapshot.rows, member, capability);
    yield {
      control: "capability",
      capability,
      answer,
      refusal: answer.allowed
        ? null
        : refusal(`capability:${capability}`, capabilityRefusal(capability)),
    };
  }

  const destination =
    context.intent === "navigate" && context.page.host
      ? destinationOf(context.page.url)
      : null;
  if (destination) {
    const policy = resolveNetworkPolicy(snapshot.network, member);
    const hasRanges = policy.rules.some((rule) => rule.type === "cidr");
    const decision =
      !hasRanges || /^[\d.:[\]]+$/.test(destination.host)
        ? egressDecision(policy, destination.host, destination.port)
        : null;
    yield {
      control: "network",
      host: destination.host,
      port: destination.port,
      policy,
      decision,
      refusal:
        decision && !decision.allowed
          ? refusal(
              `network:${policy.from}`,
              `${decision.reason} An admin can add it.`,
            )
          : null,
    };
  }
}

export function decideFromSnapshot(
  snapshot: Snapshot | undefined,
  context: PolicyContext,
): PolicyDecision | null {
  for (const check of enterpriseChecks(snapshot, context))
    if (check.refusal) return check.refusal;
  return null;
}

export async function loadSnapshot(store: EnterpriseStore): Promise<Snapshot> {
  const rows = await store.capabilityRows();
  const admins = await store.adminIds();
  const settings = await store.settings();
  const network = await store.networkPolicies();
  const addressApproved = addressApprovedServers(
    settings.mcpAllowlist.servers,
    settings.mcpAllowlist.servers.some(
      (entry) => normalizedServerAddress(entry) !== null,
    )
      ? await store.serverAddresses()
      : [],
  );
  const groups = [
    ...new Set([
      ...rows
        .filter((row) => row.scopeKind === "group")
        .map((row) => row.scopeId),
      ...network
        .filter((row) => row.scopeKind === "group")
        .map((row) => row.scopeId),
    ]),
  ];
  const groupsByUser = await store.groupMembers(groups);
  return {
    rows,
    admins,
    groupsByUser,
    settings,
    network,
    addressApproved,
    loadedAt: new Date(),
  };
}

export const loadEnterpriseSnapshot = (store: EnterpriseStore) =>
  loadSnapshot(store);

export function isBreakGlass(
  email: string,
  initialAdminEmails: readonly string[],
): boolean {
  return isConfiguredAdmin(email, initialAdminEmails);
}

export async function builtInModelFor(
  deps: {
    builtInModel?: string;
    pickedModel?: (
      actorId: string,
      threadId: string,
    ) => Promise<string | undefined>;
  },
  actorId: string,
  threadId: string | null,
): Promise<string | undefined> {
  const deployment = deps.builtInModel;
  if (!deployment || !threadId) return deployment;
  const picked = await deps.pickedModel?.(actorId, threadId);
  if (!picked) return deployment;
  const defaultProvider = deployment.split("/")[0] ?? "";
  const slash = picked.indexOf("/");
  if (slash > 0) {
    const prefix = picked.slice(0, slash);
    if (
      prefix === defaultProvider ||
      (defaultProvider !== "openrouter" && normalizePiProvider(prefix))
    ) {
      return picked;
    }
  }
  return `${defaultProvider}/${picked}`;
}
