import {
  BackgroundAgentLimitsConfigSchema,
  DEFAULT_BACKGROUND_AGENT_LIMITS,
} from "@openbot/shared/background-agents";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "../../db/client";
import {
  agentProfiles,
  agents,
  type BackgroundAgentRow,
  backgroundAgents,
  pluginGrants,
} from "../../db/schema";
import { currentEdition } from "../../edition";
import {
  BG_AGENT_PLUGIN_GRANT_KIND,
  type BgAgentActor,
  type BotGrantPolicy,
  readBotGrantPolicies,
} from "../actor-types";
import {
  BgAgentConflictError,
  BgAgentForbiddenError,
  BgAgentNotFoundError,
  BgAgentTosViolationError,
} from "../errors";
import type { BackgroundAgentDto } from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function isPgErrorCode(error: unknown, code: string): boolean {
  if (!isRecord(error)) return false;
  return (
    error.code === code ||
    error.errno === code ||
    isPgErrorCode(error.cause, code)
  );
}

function pgConstraintName(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  const constraint = error.constraint_name ?? error.constraint;
  if (typeof constraint === "string" && constraint) return constraint;
  return pgConstraintName(error.cause);
}

export function mapPgWriteError(error: unknown, slug: string): never {
  if (isPgErrorCode(error, "23505")) {
    throw new BgAgentConflictError(
      `A background agent with slug "${slug}" already exists.`,
    );
  }
  if (
    isPgErrorCode(error, "23514") &&
    pgConstraintName(error) === "bg_agents_consumer_oauth_private_check"
  ) {
    throw new BgAgentTosViolationError(
      "Consumer OAuth subscriptions are restricted to private single-owner Background Agents.",
    );
  }
  throw error;
}

export function rowToDto(
  row: BackgroundAgentRow,
  grantedBotIds: readonly string[] = [],
): BackgroundAgentDto {
  const limits = BackgroundAgentLimitsConfigSchema.parse({
    ...DEFAULT_BACKGROUND_AGENT_LIMITS,
    ...(row.limitsConfig ?? {}),
  });
  const storedPolicies = readBotGrantPolicies(row.limitsConfig);
  const grantPolicies: Record<string, BotGrantPolicy> = {};
  const uniqueGrantedBotIds = [...new Set(grantedBotIds)];
  for (const botId of uniqueGrantedBotIds) {
    grantPolicies[botId] = storedPolicies[botId] ?? "auto";
  }
  return {
    id: row.id,
    ownerUserId: row.ownerUserId,
    visibility: row.visibility,
    defaultBotId: row.defaultBotId,
    manifestId: row.manifestId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    driver: row.driver,
    executionLocality: row.executionLocality,
    authMode: row.authMode,
    hostId: row.hostId,
    endpointUrl: row.endpointUrl,
    commandConfig: row.commandConfig ?? null,
    remoteConfig: row.remoteConfig ?? null,
    capabilities: row.capabilities ?? {},
    limitsConfig: limits,
    grantedBotIds: uniqueGrantedBotIds,
    grantPolicies,
    hasOutboundCredential: row.outboundCredentialId !== null,
    hasWebhookSecret: row.webhookSecretCredentialId !== null,
    hasDeviceCredential: row.deviceCredentialId !== null,
    hasCallbackToken: row.callbackTokenHash !== null,
    callbackTokenIssuedAt: row.callbackTokenIssuedAt?.toISOString() ?? null,
    allowProactiveNotify: row.allowProactiveNotify,
    status: row.status,
    lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
    lastProbeAt: row.lastProbeAt?.toISOString() ?? null,
    lastError: row.lastError,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function canReadRow(
  actor: BgAgentActor,
  row: BackgroundAgentRow,
): boolean {
  if (row.deletedAt !== null) return false;
  return (
    row.visibility === "public" ||
    actor.role === "admin" ||
    row.ownerUserId === actor.id
  );
}

export function canManageRow(
  actor: BgAgentActor,
  row: BackgroundAgentRow,
): boolean {
  if (row.deletedAt !== null) return false;
  if (row.visibility === "public") return actor.role === "admin";
  return actor.role === "admin" || row.ownerUserId === actor.id;
}

export async function loadRowOrThrow(
  database: Database,
  id: string,
): Promise<BackgroundAgentRow> {
  const [row] = await database
    .select()
    .from(backgroundAgents)
    .where(and(eq(backgroundAgents.id, id), isNull(backgroundAgents.deletedAt)))
    .limit(1);
  if (!row) throw new BgAgentNotFoundError();
  return row;
}

export async function loadReadableRow(
  database: Database,
  actor: BgAgentActor,
  id: string,
  notFoundMessage?: string,
): Promise<BackgroundAgentRow> {
  const row = await loadRowOrThrow(database, id);
  if (!canReadRow(actor, row)) throw new BgAgentNotFoundError(notFoundMessage);
  return row;
}

export async function loadManageableRow(
  database: Database,
  actor: BgAgentActor,
  id: string,
): Promise<BackgroundAgentRow> {
  const existing = await loadRowOrThrow(database, id);
  if (!canManageRow(actor, existing)) {
    throw canReadRow(actor, existing)
      ? new BgAgentForbiddenError()
      : new BgAgentNotFoundError();
  }
  return existing;
}

export function visibleGrantWhere(
  actor: BgAgentActor,
  agentIds: readonly string[],
) {
  const restrict = actor.role !== "admin" && currentEdition() !== "personal";
  return and(
    eq(pluginGrants.kind, BG_AGENT_PLUGIN_GRANT_KIND),
    agentIds.length === 1
      ? eq(pluginGrants.ref, agentIds[0] ?? "")
      : inArray(pluginGrants.ref, [...agentIds]),
    isNull(agentProfiles.deletedAt),
    ...(restrict ? [eq(agentProfiles.ownerUserId, actor.id)] : []),
  );
}

export async function loadVisibleGrantsByAgentIds(
  database: Database,
  actor: BgAgentActor,
  agentIds: readonly string[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (agentIds.length === 0) return result;
  const rows = await database
    .select({ ref: pluginGrants.ref, agentId: pluginGrants.agentId })
    .from(pluginGrants)
    .innerJoin(agents, eq(agents.id, pluginGrants.agentId))
    .leftJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
    .where(visibleGrantWhere(actor, agentIds));
  for (const row of rows) {
    const list = result.get(row.ref) ?? [];
    list.push(row.agentId);
    result.set(row.ref, list);
  }
  return result;
}

export async function hydrateDtos(
  database: Database,
  actor: BgAgentActor,
  rows: readonly BackgroundAgentRow[],
): Promise<BackgroundAgentDto[]> {
  const grantsByAgent = await loadVisibleGrantsByAgentIds(
    database,
    actor,
    rows.map((row) => row.id),
  );
  return rows.map((row) => rowToDto(row, grantsByAgent.get(row.id) ?? []));
}

export async function hydrateDto(
  database: Database,
  actor: BgAgentActor,
  row: BackgroundAgentRow,
): Promise<BackgroundAgentDto> {
  const [dto] = await hydrateDtos(database, actor, [row]);
  return dto ?? rowToDto(row, []);
}
