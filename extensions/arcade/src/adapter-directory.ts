import type {
  BrokerApp,
  BrokerConnection,
  GrantState,
} from "../../../server/src/plugins/broker";
import { BrokerRefusalError } from "../../../server/src/plugins/connector-types";
import {
  CATALOGUE_CONCURRENCY,
  CATALOGUE_MAX_PAGES,
  CATALOGUE_PAGE_SIZE,
  DIRECTORY_CONCURRENCY,
  DIRECTORY_PAGE_SIZE,
  objectRecord,
  pagedItems,
  textOf,
  vendorCall,
} from "./adapter-paging";
import {
  authorizationRequirementOf,
  classify,
  requiredScopesOf,
  shapeOf,
  vendorStatusOf,
} from "./classify";
import type { ArcadeClientLike, ArcadeConnectionRow } from "./sdk";

const AUTH_PROVIDER_PAGE_SIZE = 100;
const AUTH_PROVIDER_MAX_PAGES = 100;
const CONNECTION_PAGE_SIZE = 100;
const CONNECTION_MAX_PAGES = 100;
const LIVE_CONNECTION_STATUS = "active";
const TOKEN_AWAITS_CONSENT_STATUSES = new Set([
  "not_started",
  "pending",
  "failed",
]);

function scopesOf(item: unknown, toolkit: string): string[] {
  const read = requiredScopesOf(item);
  if (read.kind === "read") return read.scopes;
  throw new BrokerRefusalError(
    `Arcade sent ${read.shape} where the ${read.field === "requirements" || read.field === "authorization" ? read.field : `oauth2 ${read.field}`} of one of ${toolkit}'s actions belongs, and that is what says which permissions connecting ${toolkit} asks for. A shape this deployment cannot read is not "no separate permission", so the catalogue stops here rather than count it as one. That is a change in what Arcade answers rather than a setting an operator can correct, so upgrading this deployment's @arcadeai/arcadejs is what fixes it.`,
  );
}

function requiresAuthorization(item: unknown, toolkit: string): boolean {
  const read = authorizationRequirementOf(item);
  if (read.kind === "unreadable" && read.field === "requirements") {
    throw new BrokerRefusalError(
      `Arcade sent ${read.shape} where ${toolkit}'s requirements belong, and that field is what says whether somebody has to authorize this app at all. A shape this deployment cannot read is not the vendor saying "nothing to authorize", so it is not read as one — the catalogue stops here rather than offer ${toolkit} under a flow nobody established it has. That is a change in what Arcade answers rather than a setting an operator can correct, so upgrading this deployment's @arcadeai/arcadejs is what fixes it.`,
    );
  }
  if (read.kind === "unreadable") {
    throw new BrokerRefusalError(
      `Arcade sent ${read.shape} where ${toolkit}'s authorization requirement belongs, and this deployment reads that object to decide whether connecting ${toolkit} means sending somebody to a consent screen. A shape this deployment cannot read decides neither way, so the catalogue stops here rather than guess. That is a change in what Arcade answers rather than a setting an operator can correct, so upgrading this deployment's @arcadeai/arcadejs is what fixes it.`,
    );
  }
  return read.kind === "required";
}

function connectionOf(authorizes: boolean): BrokerConnection {
  return authorizes ? { kind: "consent" } : { kind: "no-auth" };
}

export async function listApps(client: ArcadeClientLike): Promise<BrokerApp[]> {
  type Tally = Omit<
    BrokerApp,
    "classifiedCount" | "connection" | "permissionCount" | "scopedActionCount"
  > & {
    classifiedCount: number;
    scopedActionCount: number;
    permissions: Set<string>;
    authorizes: boolean;
  };
  const counts = new Map<string, Tally>();
  for await (const item of pagedItems({
    pageSize: DIRECTORY_PAGE_SIZE,
    maxPages: CATALOGUE_MAX_PAGES,
    concurrency: DIRECTORY_CONCURRENCY,
    page: (offset) =>
      vendorCall("the app catalogue listing", () =>
        client.tools.list({ limit: DIRECTORY_PAGE_SIZE, offset }),
      ),
    malformed:
      "Arcade did not answer with a tool list, so its app catalogue could not be read.",
    unending: `Arcade's catalogue never ended after ${CATALOGUE_MAX_PAGES} pages, so it is not trusted.`,
    incomplete: (seen, total) =>
      `Arcade listed ${seen} of ${total} actions, so its app catalogue is incomplete.`,
    unreadableTotal: (shown) =>
      `Arcade reported its app catalogue's total_count as ${shown}, which is not a count, so whether the catalogue was listed in full could not be checked.`,
  })) {
    const toolkit = (
      item as { toolkit?: { name?: unknown; description?: unknown } } | null
    )?.toolkit;
    const name = textOf(toolkit?.name);
    if (!name) continue;
    const classified =
      classify(objectRecord(item)?.metadata).unclassified !== true;
    const authorizes = requiresAuthorization(item, name);
    const scopes = scopesOf(item, name);
    const standing =
      counts.get(name) ??
      ({
        slug: name,
        name,
        description: textOf(toolkit?.description) ?? "",
        logo: null,
        categories: [],
        actionCount: 0,
        classifiedCount: 0,
        scopedActionCount: 0,
        permissions: new Set<string>(),
        authorizes: false,
      } satisfies Tally);
    standing.actionCount += 1;
    if (classified) standing.classifiedCount += 1;
    if (authorizes) standing.authorizes = true;
    if (scopes.length > 0) {
      standing.scopedActionCount += 1;
      standing.permissions.add([...scopes].sort().join(" "));
    }
    counts.set(name, standing);
  }
  return [...counts.values()].map(({ permissions, authorizes, ...app }) => ({
    ...app,
    permissionCount: permissions.size,
    connection: connectionOf(authorizes),
  }));
}

type AuthProvidersNamed = {
  named: Set<string>;
  unreadable: {
    action: string | undefined;
    field: "requirements" | "authorization" | "provider_id";
    shape: string;
  } | null;
};

function unreadableProviderSentence(
  toolkit: string,
  unreadable: NonNullable<AuthProvidersNamed["unreadable"]>,
): string {
  const where = unreadable.action
    ? `${toolkit}'s action ${unreadable.action}`
    : `one of ${toolkit}'s actions`;
  const field =
    unreadable.field === "provider_id"
      ? "auth provider id"
      : unreadable.field === "authorization"
        ? "authorization requirement"
        : "requirements";
  return `Arcade sent ${unreadable.shape} where ${where} carries its ${field}, so which auth provider ${toolkit}'s connections are held under could not be read — that action may name a provider the rest of the listing does not. Nothing was read as connected and nothing was withdrawn — a connection may still be live at the vendor. That is a change in what Arcade answers rather than a setting an operator can correct, so upgrading this deployment's @arcadeai/arcadejs is what fixes it.`;
}

async function authProvidersNamedBy(
  client: ArcadeClientLike,
  toolkit: string,
): Promise<AuthProvidersNamed> {
  const named = new Set<string>();
  let unreadable: AuthProvidersNamed["unreadable"] = null;
  for await (const item of pagedItems({
    pageSize: CATALOGUE_PAGE_SIZE,
    maxPages: CATALOGUE_MAX_PAGES,
    concurrency: CATALOGUE_CONCURRENCY,
    page: (offset) =>
      vendorCall(`the action listing for ${toolkit}`, () =>
        client.tools.list({ toolkit, limit: CATALOGUE_PAGE_SIZE, offset }),
      ),
    malformed: `Arcade did not answer with an action list for ${toolkit}, so the auth provider its connections are held under could not be read.`,
    unending: `Arcade's action list for ${toolkit} never ended after ${CATALOGUE_MAX_PAGES} pages, so the auth provider its connections are held under is not trusted.`,
    incomplete: (seen, total) =>
      `Arcade listed ${seen} of ${total} actions for ${toolkit}, so the auth provider its connections are held under could not be read in full.`,
    unreadableTotal: (shown) =>
      `Arcade reported the action list for ${toolkit} with a total_count of ${shown}, which is not a count, so whether the auth provider its connections are held under could be read in full is not known.`,
  })) {
    const read = authorizationRequirementOf(item);
    if (read.kind === "none") continue;
    const action = textOf(objectRecord(item)?.qualified_name);
    if (read.kind === "unreadable") {
      unreadable ??= { action, field: read.field, shape: read.shape };
      continue;
    }
    const providerId = read.authorization.provider_id;
    if (providerId === undefined || providerId === null) continue;
    const provider = textOf(providerId);
    if (provider) named.add(provider);
    else {
      unreadable ??= {
        action,
        field: "provider_id",
        shape: shapeOf(providerId),
      };
    }
  }
  return { named, unreadable };
}

export async function authProviderOf(
  client: ArcadeClientLike,
  toolkit: string,
): Promise<string | null> {
  const { named, unreadable } = await authProvidersNamedBy(client, toolkit);
  if (unreadable) return null;
  return named.size === 1 ? ([...named][0] ?? null) : null;
}

async function authProviderInstances(
  client: ArcadeClientLike,
  authProvider: string,
): Promise<Set<string>> {
  const wanted = authProvider.toLowerCase();
  const instances = new Set<string>();
  for await (const item of pagedItems({
    pageSize: AUTH_PROVIDER_PAGE_SIZE,
    maxPages: AUTH_PROVIDER_MAX_PAGES,
    page: (offset) =>
      vendorCall(
        `the auth-provider configuration listing for ${authProvider}`,
        () =>
          client.admin.authProviders.list({
            query: { limit: AUTH_PROVIDER_PAGE_SIZE, offset },
          }),
      ),
    malformed: `Arcade did not answer with an auth-provider list, so the configurations of ${authProvider} its connections are held under could not be read.`,
    unending: `Arcade's auth-provider list never ended after ${AUTH_PROVIDER_MAX_PAGES} pages, so it is not trusted.`,
    incomplete: (seen, total) =>
      `Arcade listed ${seen} of ${total} auth providers, so its configuration list is incomplete.`,
    unreadableTotal: (shown) =>
      `Arcade reported its auth-provider list's total_count as ${shown}, which is not a count, so whether the configurations of ${authProvider} were listed in full could not be checked.`,
  })) {
    const config = objectRecord(item);
    const instance = textOf(config?.id);
    if (instance && textOf(config?.provider_id)?.toLowerCase() === wanted) {
      instances.add(instance.toLowerCase());
    }
  }
  return instances;
}

export async function connectionsFor(
  client: ArcadeClientLike,
  vendorUserId: string,
  toolkit: string,
): Promise<ArcadeConnectionRow[]> {
  const { named, unreadable } = await authProvidersNamedBy(client, toolkit);
  if (unreadable) {
    throw new BrokerRefusalError(
      unreadableProviderSentence(toolkit, unreadable),
    );
  }
  if (named.size !== 1) {
    throw new BrokerRefusalError(
      named.size === 0
        ? `Arcade's action listing for ${toolkit} names no auth provider at all, so which of this account's connections belong to ${toolkit} could not be read. Nothing was read as connected and nothing was withdrawn — a connection may still be live at the vendor. Give ${toolkit} an auth provider in the Arcade dashboard and try again.`
        : `Arcade's action listing for ${toolkit} names ${named.size} different auth providers (${[...named].sort().join(", ")}), so which of this account's connections belong to ${toolkit} could not be read. Nothing was read as connected and nothing was withdrawn — a connection may still be live at the vendor. Settle ${toolkit} on one auth provider in the Arcade dashboard and try again.`,
    );
  }
  const [authProvider] = [...named];
  const instances = await authProviderInstances(client, authProvider ?? "");
  const rows: ArcadeConnectionRow[] = [];
  for await (const item of pagedItems({
    pageSize: CONNECTION_PAGE_SIZE,
    maxPages: CONNECTION_MAX_PAGES,
    page: (offset) =>
      vendorCall(`the connection listing for ${toolkit}`, () =>
        client.admin.userConnections.list({
          user_id: vendorUserId,
          limit: CONNECTION_PAGE_SIZE,
          offset,
        }),
      ),
    malformed: `Arcade did not answer with a connection list, so what this account holds at ${toolkit} could not be read.`,
    unending: `Arcade's connection list never ended after ${CONNECTION_MAX_PAGES} pages, so it is not trusted.`,
    incomplete: (seen, total) =>
      `Arcade listed ${seen} of ${total} connections, so what this account holds at ${toolkit} could not be read in full.`,
    unreadableTotal: (shown) =>
      `Arcade reported its connection list's total_count as ${shown}, which is not a count, so whether what this account holds at ${toolkit} was listed in full could not be checked.`,
  })) {
    const row = Array.isArray(item) ? null : objectRecord(item);
    if (!row) {
      throw new Error(
        `Arcade's connection list carried ${shapeOf(item)} where a connection belongs, so what this account holds at ${toolkit} could not be read.`,
      );
    }
    const instance = textOf(row.provider_id)?.toLowerCase();
    if (instance !== undefined && instances.has(instance)) {
      rows.push(row as ArcadeConnectionRow);
    }
  }
  return rows;
}

export function connectionIsLive(row: ArcadeConnectionRow): boolean {
  const status = vendorStatusOf(row.connection_status);
  if (status.kind === "absent") return true;
  return status.kind === "text" && status.text === LIVE_CONNECTION_STATUS;
}

export async function deleteConnection(
  client: ArcadeClientLike,
  connectionId: string | undefined,
): Promise<void> {
  if (!connectionId) {
    throw new Error("Arcade connection has no connection_id to delete.");
  }
  await vendorCall("a connection delete", () =>
    client.admin.userConnections.delete(connectionId),
  );
}

function grantStateOf(item: unknown): GrantState[] {
  const tool = objectRecord(item);
  const action = textOf(tool?.qualified_name);
  if (!action) return [];
  const requirements = objectRecord(tool?.requirements);
  const rawSecrets = requirements?.secrets;
  if (
    rawSecrets !== undefined &&
    rawSecrets !== null &&
    !Array.isArray(rawSecrets)
  ) {
    return [
      {
        action,
        state: "unknown",
        reason:
          "Arcade listed this action's deployment secrets as something other than a list, so whether any is unset could not be read.",
      },
    ];
  }
  const missing: string[] = [];
  let secretUnreadable = false;
  for (const raw of Array.isArray(rawSecrets) ? rawSecrets : []) {
    const secret = objectRecord(raw);
    const key = textOf(secret?.key);
    if (!key) {
      secretUnreadable = true;
      continue;
    }
    if (secret?.met === false) missing.push(key);
    else if (secret?.met !== true) secretUnreadable = true;
  }
  if (missing.length > 0) return [{ action, state: "needs-operator", missing }];
  if (secretUnreadable) {
    return [
      {
        action,
        state: "unknown",
        reason:
          "Arcade listed a deployment secret for this action without saying whether it is set.",
      },
    ];
  }
  const read = authorizationRequirementOf(item);
  if (read.kind === "none") {
    return [
      {
        action,
        state: "authorized",
        scopes: [],
        authorization: "not-required",
      },
    ];
  }
  if (read.kind === "unreadable") {
    return [
      {
        action,
        state: "unknown",
        reason:
          read.field === "requirements"
            ? `Arcade listed this action's requirements as ${read.shape}, so what this account holds could not be read.`
            : `Arcade listed this action's authorization as ${read.shape}, so what this account holds could not be read.`,
      },
    ];
  }
  const scopesRead = requiredScopesOf(item);
  if (scopesRead.kind === "unreadable") {
    return [
      {
        action,
        state: "unknown",
        reason: `Arcade listed the permissions this action needs as ${scopesRead.shape}, so what this account holds could not be read.`,
      },
    ];
  }
  const { scopes } = scopesRead;
  const tokenStatus = vendorStatusOf(read.authorization.token_status);
  if (tokenStatus.kind !== "text") {
    return [
      {
        action,
        state: "unknown",
        reason:
          tokenStatus.kind === "absent"
            ? "Arcade's listing did not say whether this account holds a token for this action."
            : `Arcade's listing gave this account's token status for this action as ${tokenStatus.shape}, so whether it is held could not be read.`,
      },
    ];
  }
  if (tokenStatus.text === "completed") {
    return [{ action, state: "authorized", scopes, authorization: "held" }];
  }
  if (TOKEN_AWAITS_CONSENT_STATUSES.has(tokenStatus.text)) {
    return [{ action, state: "needs-consent", scopes }];
  }
  return [
    {
      action,
      state: "unknown",
      reason:
        "Arcade's listing gave this account's token status for this action in a spelling this deployment does not read.",
    },
  ];
}

export async function grantsFor(
  client: ArcadeClientLike,
  vendorUserId: string,
  toolkit: string,
): Promise<GrantState[]> {
  const grants: GrantState[] = [];
  for await (const item of pagedItems({
    pageSize: CATALOGUE_PAGE_SIZE,
    maxPages: CATALOGUE_MAX_PAGES,
    concurrency: CATALOGUE_CONCURRENCY,
    page: (offset) =>
      vendorCall(`the action listing for ${toolkit}`, () =>
        client.tools.list({
          toolkit,
          user_id: vendorUserId,
          limit: CATALOGUE_PAGE_SIZE,
          offset,
        }),
      ),
    malformed: `Arcade did not answer with an action list for ${toolkit}, so what this account holds there could not be read.`,
    unending: `Arcade's action list for ${toolkit} never ended after ${CATALOGUE_MAX_PAGES} pages, so it is not trusted.`,
    incomplete: (seen, total) =>
      `Arcade listed ${seen} of ${total} actions for ${toolkit}, so what this account holds there could not be read in full.`,
    unreadableTotal: (shown) =>
      `Arcade reported the action list for ${toolkit} with a total_count of ${shown}, which is not a count, so whether what this account holds there was listed in full could not be checked.`,
  })) {
    grants.push(...grantStateOf(item));
  }
  return grants;
}
