import { isOpenBotActor } from "@openbot/shared/openbot-actor";
import { and, eq, sql } from "drizzle-orm";
import { type AuditInitiator, DEPLOYMENT_INITIATOR } from "../../audit";
import { isQueryFailure, withoutStatement } from "../../db/query-failure";
import { pendingAuthorizations } from "../../db/schema";
import { type ServerAccess, ServerUnresolvableError } from "../access";
import type { BrokerConnection, RecordedScheme } from "../broker";
import { type CatalogueEntry, resolveServerUrl } from "../catalogue";
import { type ListedTool, McpServerError } from "../mcp";
import {
  type AccessToken,
  type ConnectionFootprint,
  DEPLOYMENT_ACTOR,
  NUL,
  type OAuthClient,
  OFFERABLE_TOOL_NAME,
  type PendingAuthorization,
  PluginInvariantError,
  type PluginKind,
  SchemaUnstorableError,
  type StorableTool,
  TOKEN_TIMEOUT_MS,
  TokenRefusedError,
  UNATTRIBUTED_ACTOR,
} from "./types";

export function grantTargetType(kind: PluginKind): string {
  if (kind === "mcp") return "mcp_tool";
  if (kind === "bot") return "agent";
  return "skill";
}

export function withoutNul(value: unknown, ancestors: Set<object>): unknown {
  if (typeof value === "string") return value.replaceAll(NUL, "");
  if (typeof value !== "object" || value === null) return value;
  if (ancestors.has(value)) {
    throw new SchemaUnstorableError(
      "The schema refers back to itself, so it is not a value JSON can hold.",
    );
  }
  ancestors.add(value);
  const stripped: unknown = Array.isArray(value)
    ? value.map((item) => withoutNul(item, ancestors))
    : Object.fromEntries(
        Object.entries(value).map(([key, nested]) => [
          key.replaceAll(NUL, ""),
          withoutNul(nested, ancestors),
        ]),
      );
  ancestors.delete(value);
  return stripped;
}

export function storableSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  return withoutNul(schema, new Set()) as Record<string, unknown>;
}

export function storableTools(
  serverId: string,
  listed: ListedTool[],
): { rows: StorableTool[]; skipped: string[] } {
  const byName = new Map<string, StorableTool>();
  const skipped = new Set<string>();
  for (const tool of listed) {
    const name = tool.name.replaceAll(NUL, "");
    if (!OFFERABLE_TOOL_NAME.test(name)) {
      skipped.add(name);
      continue;
    }
    if (byName.has(name)) continue;
    byName.set(name, {
      serverId,
      name,
      vendorName: (tool.vendorName ?? name).replaceAll(NUL, ""),
      description: (tool.description ?? "").replaceAll(NUL, ""),
      inputSchema: storableSchema(tool.inputSchema ?? {}),
      effect: tool.effect ?? null,
      destructive: tool.destructive ?? false,
      unclassified: tool.unclassified ?? false,
      declaredRead: tool.declaredRead ?? false,
      version: tool.version?.replaceAll(NUL, "") ?? null,
    });
  }
  return { rows: [...byName.values()], skipped: [...skipped] };
}

export function isDeploymentFault(error: unknown): error is Error {
  return (
    error instanceof ServerUnresolvableError ||
    error instanceof PluginInvariantError ||
    isQueryFailure(error)
  );
}

export function deploymentFaultSentence(error: Error): string {
  return withoutStatement(error);
}

export const toolNameFor = (ref: string) => `mcp__${ref.replace("/", "__")}`;

export function refFromToolName(toolName: string): string | null {
  if (!toolName.startsWith("mcp__")) return null;
  const rest = toolName.slice("mcp__".length);
  const separator = rest.indexOf("__");
  if (separator <= 0) return null;
  return `${rest.slice(0, separator)}/${rest.slice(separator + 2)}`;
}

export function unlistedAdvertisedTools(
  entry: CatalogueEntry | null,
  advertised: readonly string[],
): string[] {
  if (!entry || entry.writeTools.length === 0 || entry.readTools) return [];
  if (entry.auth.kind !== "user-oauth" || entry.auth.scopes.length > 0) {
    return [];
  }
  const writes = new Set(entry.writeTools);
  return advertised.filter((name) => !writes.has(name)).sort();
}

export const iso = (value: Date | string | null): string | null =>
  value === null ? null : value instanceof Date ? value.toISOString() : value;

export function initiatedBy(actor: string): { initiator?: AuditInitiator } {
  return isOpenBotActor(actor) ? { initiator: DEPLOYMENT_INITIATOR } : {};
}

export const reachedAsFor = (access: ServerAccess, actorId: string): string =>
  access.reachedAs === "person"
    ? actorId || UNATTRIBUTED_ACTOR
    : DEPLOYMENT_ACTOR;

export function effectiveUrl(
  row: { id: string; url: string },
  entry: CatalogueEntry | null,
): string {
  if (!entry || entry.host === null) return row.url;
  return resolveServerUrl(row.id)?.url ?? row.url;
}

export async function exchangeRefreshTokenOverHttp(input: {
  tokenUrl: string;
  client: OAuthClient;
  refreshToken: string;
}): Promise<AccessToken> {
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: input.refreshToken,
    client_id: input.client.clientId,
  });
  if (input.client.clientSecret) {
    params.set("client_secret", input.client.clientSecret);
  }
  const response = await fetch(input.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: params,
    redirect: "manual",
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!response.ok) {
    const refusal = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    const code =
      typeof refusal?.error === "string" ? refusal.error.slice(0, 64) : null;
    throw new TokenRefusedError(
      `The vendor would not renew this access (${response.status}).${code ? ` (${code})` : ""}`,
      code,
    );
  }
  const body = (await response.json().catch(() => null)) as {
    access_token?: unknown;
    expires_in?: unknown;
    refresh_token?: unknown;
  } | null;
  if (!body) {
    throw new McpServerError(
      "The vendor answered this renewal with something other than a token.",
    );
  }
  if (typeof body.access_token !== "string" || !body.access_token) {
    throw new McpServerError("The vendor renewed this access with no token.");
  }
  return {
    accessToken: body.access_token,
    expiresInSeconds:
      typeof body.expires_in === "number" ? body.expires_in : undefined,
    refreshToken:
      typeof body.refresh_token === "string" && body.refresh_token
        ? body.refresh_token
        : undefined,
  };
}

export function isUsableClient(value: unknown): value is OAuthClient {
  if (typeof value !== "object" || value === null) return false;
  const { clientId, clientSecret } = value as Partial<OAuthClient>;
  return (
    typeof clientId === "string" &&
    clientId !== "" &&
    typeof clientSecret === "string"
  );
}

export function connectionSiblings(
  of: ConnectionFootprint,
  among: readonly ConnectionFootprint[],
): string[] {
  const provider = of.authProvider.toLowerCase();
  const found = new Set<string>();
  for (const other of among) {
    if (other.app === of.app) continue;
    if (other.vendorUserId !== of.vendorUserId) continue;
    if (other.authProvider.toLowerCase() !== provider) continue;
    found.add(other.app);
  }
  return [...found].sort();
}

export function pendingAuthorizationFromRow(
  row: Record<string, unknown>,
): PendingAuthorization {
  const when = (v: unknown) =>
    v === null || v === undefined ? null : new Date(v as string | Date);
  return {
    actorId: row.actor_id as string,
    serverId: row.server_id as string,
    action: row.action as string,
    holder: row.holder as PendingAuthorization["holder"],
    userId: (row.user_id as string | null) ?? null,
    vendorUserId: row.vendor_user_id as string,
    authId: (row.auth_id as string | null) ?? null,
    createdAt: when(row.created_at) as Date,
    completedAt: when(row.completed_at),
    outcome: (row.outcome as PendingAuthorization["outcome"]) ?? null,
  };
}

function attemptInstant(createdAt: Date | string): Date {
  const instant =
    createdAt instanceof Date
      ? createdAt
      : typeof createdAt === "string"
        ? new Date(createdAt)
        : new Date(Number.NaN);
  if (Number.isNaN(instant.getTime())) {
    throw new Error(
      `An authorization attempt's created_at must be a Date or an ISO timestamp, not ${JSON.stringify(createdAt) ?? String(createdAt)}.`,
    );
  }
  return instant;
}

export function attemptNamed(actorId: string, createdAt: Date | string) {
  return and(
    eq(pendingAuthorizations.actorId, actorId),
    sql`date_trunc('milliseconds', ${pendingAuthorizations.createdAt}) = ${attemptInstant(createdAt).toISOString()}::timestamptz`,
  );
}

export function schemeFor(connection: BrokerConnection): RecordedScheme | null {
  switch (connection.kind) {
    case "consent":
      return "OAUTH2";
    case "self-registering":
      return "DCR_OAUTH";
    case "fields":
      return connection.authScheme;
    case "no-auth":
      return "NO_AUTH";
    case "unsupported":
      return null;
  }
}

export function withoutEmptyOptionals(
  args: Record<string, unknown>,
  schema: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const required = new Set(
    Array.isArray(schema?.required) ? (schema.required as string[]) : [],
  );
  return Object.fromEntries(
    Object.entries(args).filter(
      ([key, value]) => required.has(key) || value !== "",
    ),
  );
}
