import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  brokeredConnections,
  credentials as credentialRows,
  mcpServers,
} from "../../db/schema";
import {
  accessFor,
  BROKERED_PROFILE,
  type BrokerProvider,
  toolkitOfFor,
} from "../access";
import { type Decides, type SchemeKind, schemeKind } from "../broker";
import { catalogueEntry } from "../catalogue";
import { DEV_ACTOR_ID } from "../connector-types";
import { registerDynamicClient, revokeOAuthToken } from "../oauth";
import {
  type AccountAnswer,
  type AccountMode,
  type AccountRef,
  accountFor,
  personAccount,
} from "../shared-accounts";
import { filedUnder } from "../single-user-identity";
import { createAuthHelpers } from "./context-auth";
import { createGrantLookupHelpers } from "./context-grants";
import { createSiblingHelpers } from "./context-siblings";
import { exchangeRefreshTokenOverHttp } from "./tool-helpers";
import {
  CatalogueEntryUnknownError,
  CustomServerRefusedError,
  PluginInvariantError,
  type PluginStoreOptions,
} from "./types";

type BrokeredAppRow = {
  id: string;
  authScheme: string | null;
  accountMode: AccountMode | null;
  sharedVendorUserId: string | null;
};

export function createStoreContext(options: PluginStoreOptions) {
  const { database, auditStore, credentials, encryptionKey, broker } = options;
  const injectedVendor = options.callVendor;
  const exchangeRefreshToken =
    options.exchangeRefreshToken ?? exchangeRefreshTokenOverHttp;
  const registerClient = options.registerClient ?? registerDynamicClient;
  const revokeToken = options.revokeOAuthToken ?? revokeOAuthToken;
  const brokerProvider: BrokerProvider = options.brokerProvider;
  const exchangeChains = new Map<string, Promise<unknown>>();
  const grantLookups = createGrantLookupHelpers(database);

  function serialized<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = exchangeChains.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(work);
    exchangeChains.set(key, next);
    void next
      .catch(() => {})
      .finally(() => {
        if (exchangeChains.get(key) === next) exchangeChains.delete(key);
      });
    return next;
  }

  async function personAccountOf(userId: string): Promise<AccountRef> {
    return personAccount(
      userId,
      userId === DEV_ACTOR_ID
        ? await filedUnder(database, brokerProvider, userId)
        : null,
    );
  }

  async function brokeredAppRowsAt(
    urls: string[],
  ): Promise<Map<string, BrokeredAppRow>> {
    const answering = new Map<string, BrokeredAppRow>();
    if (urls.length === 0) return answering;
    const rows = await database
      .select({
        id: mcpServers.id,
        url: mcpServers.url,
        authScheme: mcpServers.authScheme,
        accountMode: mcpServers.accountMode,
        sharedVendorUserId: mcpServers.sharedVendorUserId,
      })
      .from(mcpServers)
      .where(inArray(mcpServers.url, urls))
      .orderBy(asc(mcpServers.id));
    for (const { url, ...row } of rows) {
      if (!answering.has(url)) answering.set(url, row);
    }
    return answering;
  }

  async function brokeredAppRow(
    toolkit: string,
  ): Promise<BrokeredAppRow | null> {
    const url = `${BROKERED_PROFILE[brokerProvider].scheme}${toolkit}`;
    return (await brokeredAppRowsAt([url])).get(url) ?? null;
  }

  async function brokeredAppScheme(toolkit: string): Promise<string | null> {
    return (await brokeredAppRow(toolkit))?.authScheme ?? null;
  }

  async function brokeredAppKind(toolkit: string): Promise<SchemeKind> {
    return schemeKind(await brokeredAppScheme(toolkit));
  }

  async function accountRefFor(
    serverId: string,
    actorId: string,
  ): Promise<
    | { ref: AccountRef; title: string; mode: AccountMode; appId: string }
    | { refusal: string }
  > {
    const [dialled] = await database
      .select({
        title: mcpServers.title,
        provenance: mcpServers.provenance,
        url: mcpServers.url,
        authScheme: mcpServers.authScheme,
        accountMode: mcpServers.accountMode,
        sharedVendorUserId: mcpServers.sharedVendorUserId,
      })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    if (!dialled) return { refusal: `Supabots has no app called ${serverId}.` };
    const toolkit =
      dialled.provenance === brokerProvider
        ? toolkitOfFor(brokerProvider, dialled.url)
        : null;
    const app = toolkit ? await brokeredAppRow(toolkit) : null;
    if (toolkit && !app) {
      return { refusal: `Supabots has no app called ${serverId}.` };
    }
    const row = app
      ? {
          title: dialled.title,
          provenance: dialled.provenance,
          authScheme: app.authScheme,
          accountMode: app.accountMode,
          sharedVendorUserId: app.sharedVendorUserId,
        }
      : dialled;
    const appId = app?.id ?? serverId;
    const answer = accountFor(row, actorId);
    type _RefDecides = Decides<
      AccountAnswer["kind"],
      {
        none: "refused";
        person: "actor";
        deployment: "shared";
        ambiguous: "refused";
      }
    >;
    if (answer.kind === "none") {
      return { refusal: `${row.title} needs no account.` };
    }
    if (answer.kind === "ambiguous") return { refusal: answer.message };
    if (answer.kind === "person") {
      if (!actorId) {
        return {
          refusal: `${row.title} runs in the account of the person asking, and this run is not attributed to anybody.`,
        };
      }
      return {
        ref: await personAccountOf(actorId),
        title: row.title,
        mode: "personal",
        appId,
      };
    }
    if (!row.sharedVendorUserId) {
      throw new PluginInvariantError(
        `${appId} is Shared and holds no deployment identity; switch it to Personal and back.`,
      );
    }
    return {
      ref: { holder: "deployment", vendorUserId: row.sharedVendorUserId },
      title: row.title,
      mode: "shared",
      appId,
    };
  }

  const accountRow = (toolkit: string, account: AccountRef) =>
    account.holder === "person"
      ? and(
          eq(brokeredConnections.provider, brokerProvider),
          eq(brokeredConnections.app, toolkit),
          eq(brokeredConnections.holder, "person"),
          eq(brokeredConnections.userId, account.userId),
        )
      : and(
          eq(brokeredConnections.provider, brokerProvider),
          eq(brokeredConnections.app, toolkit),
          eq(brokeredConnections.holder, "deployment"),
          eq(brokeredConnections.vendorUserId, account.vendorUserId),
        );

  async function requireCredentialOfKind(
    serverTitle: string,
    serverId: string,
    credentialId: string,
    kind: "mcp" | null,
  ): Promise<void> {
    if (!kind) {
      throw new CustomServerRefusedError(
        `${serverTitle} takes no credential when it is added.`,
      );
    }
    const looksLikeId =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        credentialId,
      );
    const [named] = looksLikeId
      ? await database
          .select({
            kind: credentialRows.kind,
            provider: credentialRows.provider,
          })
          .from(credentialRows)
          .where(
            and(
              eq(credentialRows.id, credentialId),
              isNull(credentialRows.revokedAt),
            ),
          )
      : [];
    if (named?.kind !== kind || named.provider !== serverId) {
      throw new CustomServerRefusedError(
        "That is not a credential this server can use. Add the server's own token instead.",
      );
    }
  }

  function requireNotBrokered(
    serverId: string,
    existing:
      | { provenance: string; url: string; authScheme: string | null }
      | undefined,
  ) {
    if (!existing) return;
    if (accessFor(existing, null).credential !== "brokered") return;
    throw new CustomServerRefusedError(
      `${serverId} is an app people connect through Supabots, and people may have connected their accounts to it. Remove the app first, which ends those accounts, and the name is then free.`,
    );
  }

  async function requireServer(serverId: string) {
    const [row] = await database
      .select()
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
      .limit(1);
    if (!row) throw new CatalogueEntryUnknownError(serverId);
    const entry = catalogueEntry(row.id);
    if (row.provenance === "first-party" && !entry) {
      throw new CatalogueEntryUnknownError(row.id);
    }
    const toolkit =
      row.provenance === brokerProvider
        ? toolkitOfFor(brokerProvider, row.url)
        : null;
    const app = toolkit ? await brokeredAppRow(toolkit) : null;
    const access = accessFor(
      app
        ? { ...row, authScheme: app.authScheme, accountMode: app.accountMode }
        : row,
      entry,
    );
    return { row, entry, access, app };
  }

  const auth = createAuthHelpers({
    options,
    brokerProvider,
    exchangeRefreshToken,
    registerClient,
    serialized,
    accountRefFor,
    accountRow,
    brokeredAppKind,
    requireServer,
  });

  const siblings = createSiblingHelpers({
    database,
    auditStore,
    broker,
    brokerProvider,
    accountRow,
    brokeredAppKind,
  });

  return {
    options,
    database,
    auditStore,
    credentials,
    encryptionKey,
    injectedVendor,
    exchangeRefreshToken,
    registerClient,
    revokeToken,
    broker,
    brokerProvider,
    exchangeChains,
    serialized,
    ...grantLookups,
    personAccountOf,
    accountRefFor,
    accountRow,
    requireCredentialOfKind,
    requireNotBrokered,
    requireServer,
    brokeredAppRow,
    brokeredAppRowsAt,
    brokeredAppScheme,
    brokeredAppKind,
    ...auth,
    ...siblings,
  };
}

export type StoreContext = ReturnType<typeof createStoreContext>;
