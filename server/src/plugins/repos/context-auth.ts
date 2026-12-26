import { connectAppRefusal } from "@openbot/shared/connect-prompt";
import { and, eq } from "drizzle-orm";
import { EntraTokenRefusedError } from "../../auth/entra-refusal";
import { decryptSecret } from "../../credentials";
import {
  brokeredConnections,
  credentials as credentialRows,
  mcpServers,
  mcpUserCredentials,
} from "../../db/schema";
import type { BrokerProvider, ServerAccess } from "../access";
import type { Decides, SchemeKind } from "../broker";
import type { CatalogueEntry } from "../catalogue";
import type { RemoteOAuthConfig } from "../remote-oauth";
import type { AccountMode, AccountRef } from "../shared-accounts";
import { createOAuthClientHelpers } from "./context-oauth-clients";
import { entraRefusal, resolveRemoteAccessToken } from "./context-remote-token";
import { isUsableClient } from "./tool-helpers";
import {
  INVALID_GRANT,
  PluginInvariantError,
  PluginRefusedError,
  type PluginStoreOptions,
  type StoredClient,
  TokenRefusedError,
} from "./types";

export type AuthContextDeps = {
  options: PluginStoreOptions;
  brokerProvider: BrokerProvider;
  exchangeRefreshToken: NonNullable<PluginStoreOptions["exchangeRefreshToken"]>;
  registerClient: NonNullable<PluginStoreOptions["registerClient"]>;
  serialized: <T>(key: string, work: () => Promise<T>) => Promise<T>;
  accountRefFor: (
    serverId: string,
    actorId: string,
  ) => Promise<
    | { ref: AccountRef; title: string; mode: AccountMode; appId: string }
    | { refusal: string }
  >;
  accountRow: (toolkit: string, account: AccountRef) => ReturnType<typeof and>;
  brokeredAppKind: (toolkit: string) => Promise<SchemeKind>;
  requireServer: (
    serverId: string,
  ) => Promise<{ entry: CatalogueEntry | null }>;
};

export function createAuthHelpers(deps: AuthContextDeps) {
  const {
    options,
    brokerProvider,
    exchangeRefreshToken,
    registerClient,
    serialized,
    accountRefFor,
    accountRow,
    brokeredAppKind,
    requireServer,
  } = deps;
  const { database, credentials, encryptionKey, broker } = options;
  const oauthClients = createOAuthClientHelpers({
    options,
    registerClient,
    requireServer,
  });

  async function connectionTokenFor(
    row: {
      id: string;
      title: string;
      credentialId: string | null;
      entraScope?: string | null;
      oauth?: RemoteOAuthConfig | null;
    },
    entry: CatalogueEntry | null,
    actorId: string,
    access: ServerAccess,
    gatedMode?: AccountMode | null,
  ): Promise<{ token?: string; vendorUserId?: string }> {
    if (access.credential === "brokered") {
      if (!actorId) {
        throw new PluginRefusedError(
          `${row.title} runs in the account of the person asking, and this run is not attributed to anybody.`,
          null,
        );
      }
      if (!access.toolkit) {
        throw new PluginInvariantError(
          `${row.id} resolves to a brokered credential with no app in its url.`,
        );
      }
      type _NoAuthGateDecides = Decides<
        SchemeKind,
        {
          key: "demands a connection row";
          consent: "demands a connection row";
          none: "lets the call through with no row";
          unreadable: "demands a connection row";
        }
      >;
      if ((await brokeredAppKind(access.toolkit)) === "none") return {};
      const resolved = await accountRefFor(row.id, actorId);
      if ("refusal" in resolved) {
        throw new PluginRefusedError(resolved.refusal, null);
      }
      if (gatedMode && resolved.mode !== gatedMode) {
        throw new PluginRefusedError(
          `${row.title} changed how it is shared while this call was being checked, so it was not called. Ask again.`,
          null,
        );
      }
      if (
        broker &&
        !broker.grantIsLocal &&
        access.transport === brokerProvider
      ) {
        return { vendorUserId: resolved.ref.vendorUserId };
      }
      const [connected] = await database
        .select({ vendorUserId: brokeredConnections.vendorUserId })
        .from(brokeredConnections)
        .where(accountRow(access.toolkit, resolved.ref))
        .limit(1);
      if (!connected) {
        throw new PluginRefusedError(
          resolved.ref.holder === "deployment"
            ? connectAppRefusal({
                serverId: row.id,
                title: row.title,
                message: `${row.title} uses a shared account, and nobody has connected it yet. Ask an admin to connect it.`,
                reason: "shared",
              })
            : connectAppRefusal({
                serverId: row.id,
                title: row.title,
                message: `You have not connected your ${row.title} account. Connect it and ask again.`,
              }),
          null,
        );
      }
      return { vendorUserId: connected.vendorUserId };
    }
    if (access.credential === "person-entra") {
      if (!actorId) {
        throw new PluginRefusedError(
          `${row.title} answers as the person asking, and this run is not attributed to anybody.`,
          null,
        );
      }
      if (!options.entra || !row.entraScope) {
        throw new PluginRefusedError(
          `${row.title} needs Microsoft sign-in, and it isn't set up. Ask an admin to set it up.`,
          null,
        );
      }
      try {
        return { token: await options.entra.tokenFor(actorId, row.entraScope) };
      } catch (error) {
        if (error instanceof EntraTokenRefusedError) {
          throw new PluginRefusedError(
            entraRefusal(error.reason, row.title),
            null,
          );
        }
        throw error;
      }
    }
    if (access.credential !== "person-oauth") {
      const token = row.credentialId
        ? await oauthClients.secretFor(
            row.credentialId,
            `${row.id} is missing its key, so this can't be done. Ask an admin to add it again.`,
          )
        : undefined;
      return { token };
    }
    if (!entry && row.oauth) {
      return {
        token: await resolveRemoteAccessToken(
          {
            options,
            serialized,
            storedOAuthClient: oauthClients.storedOAuthClient,
            rotateConnectionToken: oauthClients.rotateConnectionToken,
          },
          row,
          row.oauth,
          actorId,
        ),
      };
    }
    if (entry?.auth.kind !== "user-oauth") {
      throw new PluginInvariantError(
        `${row.id} resolves to a per-person credential with no user-oauth catalogue entry.`,
      );
    }
    if (!actorId) {
      throw new PluginRefusedError(
        `${row.id} answers as the person asking, and this run is not attributed to anybody.`,
        null,
      );
    }
    const [held] = await database
      .select({ credentialId: mcpUserCredentials.credentialId })
      .from(mcpUserCredentials)
      .where(
        and(
          eq(mcpUserCredentials.serverId, row.id),
          eq(mcpUserCredentials.userId, actorId),
        ),
      )
      .limit(1);
    if (!held) {
      throw new PluginRefusedError(
        connectAppRefusal({
          serverId: row.id,
          title: entry.title,
          message: `You have not connected your ${entry.title} account. Connect it and ask again.`,
        }),
        null,
      );
    }
    const { tokenUrl } = entry.auth;
    const { title } = entry;
    const registrationUrl =
      entry.auth.clientRegistration === "dynamic"
        ? entry.auth.registrationUrl
        : undefined;
    const noClient = registrationUrl
      ? `${title} needs connecting again, so this can't be done. Reconnect it on Connections and ask again.`
      : `${title} isn't set up yet, so this can't be done. Ask an admin to finish setting it up.`;
    const unusableClient = registrationUrl
      ? `${title} needs connecting again. Reconnect it on Connections and ask again.`
      : `${title} isn't set up correctly. Ask an admin to set it up again.`;
    const clientReplaced = `${title} needs connecting again, so this wasn't done. Reconnect it on Connections and ask again.`;
    if (!row.credentialId) throw new PluginRefusedError(noClient, null);

    async function currentClient(): Promise<StoredClient> {
      const [server] = await database
        .select({
          credentialId: mcpServers.credentialId,
          registeredAt: credentialRows.createdAt,
        })
        .from(mcpServers)
        .leftJoin(
          credentialRows,
          eq(credentialRows.id, mcpServers.credentialId),
        )
        .where(eq(mcpServers.id, row.id))
        .limit(1);
      if (!server?.credentialId) throw new PluginRefusedError(noClient, null);
      const decrypted = await oauthClients.secretFor(
        server.credentialId,
        unusableClient,
      );
      let parsed: unknown;
      try {
        parsed = JSON.parse(decrypted);
      } catch {
        throw new PluginRefusedError(unusableClient, null);
      }
      if (!isUsableClient(parsed)) {
        throw new PluginRefusedError(unusableClient, null);
      }
      return { client: parsed, registeredAt: server.registeredAt };
    }

    return serialized(`${row.id}:${actorId}`, async () => {
      const stored = await currentClient();
      let presented: string | null = null;
      try {
        return await database.transaction(async (transaction) => {
          const [current] = await transaction
            .select({
              credentialId: mcpUserCredentials.credentialId,
              scope: mcpUserCredentials.scope,
            })
            .from(mcpUserCredentials)
            .where(
              and(
                eq(mcpUserCredentials.serverId, row.id),
                eq(mcpUserCredentials.userId, actorId),
              ),
            )
            .limit(1);
          if (!current) {
            throw new PluginRefusedError(
              connectAppRefusal({
                serverId: row.id,
                title,
                message: `You have not connected your ${title} account. Connect it and ask again.`,
              }),
              null,
            );
          }
          const [locked] = await transaction
            .select({
              encryptedValue: credentialRows.encryptedValue,
              revokedAt: credentialRows.revokedAt,
            })
            .from(credentialRows)
            .where(eq(credentialRows.id, current.credentialId))
            .for("update");
          if (!locked || locked.revokedAt) {
            throw new PluginRefusedError(
              connectAppRefusal({
                serverId: row.id,
                title,
                message: `Your ${title} access was withdrawn. Connect it again.`,
              }),
              null,
            );
          }
          const refreshToken = await decryptSecret(
            encryptionKey,
            locked.encryptedValue,
          );
          presented = current.credentialId;
          const minted = await exchangeRefreshToken({
            tokenUrl,
            client: stored.client,
            refreshToken,
          });
          if (minted.refreshToken && minted.refreshToken !== refreshToken) {
            await oauthClients.rotateConnectionToken(
              {
                credentialId: current.credentialId,
                refreshToken: minted.refreshToken,
              },
              transaction,
            );
          }
          return { token: minted.accessToken };
        });
      } catch (error) {
        if (
          error instanceof TokenRefusedError &&
          error.code === INVALID_GRANT &&
          presented
        ) {
          await credentials.revoke(presented);
          throw new PluginRefusedError(
            connectAppRefusal({
              serverId: row.id,
              title,
              message: `Your ${title} access was withdrawn at the vendor, so this was not done. Reconnect it and ask again.`,
              reason: "reconnect",
              at: new Date().toISOString(),
            }),
            null,
          );
        }
        return oauthClients.refuseAndReplaceEvictedClient({
          error,
          clientRegisteredAt: stored.registeredAt,
          registrationUrl,
          serverId: row.id,
          refusal: clientReplaced,
        });
      }
    });
  }

  return {
    ...oauthClients,
    connectionTokenFor,
  };
}
