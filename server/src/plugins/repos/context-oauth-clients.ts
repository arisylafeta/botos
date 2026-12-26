import { eq, sql } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  type CredentialExecutor,
  CredentialUnusableError,
  decryptCredentialForUse,
  decryptSecret,
  encryptSecret,
} from "../../credentials";
import {
  credentials as credentialRows,
  mcpServers,
  mcpUserCredentials,
} from "../../db/schema";
import type { CatalogueEntry } from "../catalogue";
import { sanitizeAccountLabel } from "../oauth";
import { isUsableClient } from "./tool-helpers";
import {
  CLIENT_REREGISTRATION_BACKOFF_MS,
  CustomServerRefusedError,
  INVALID_CLIENT,
  type OAuthClient,
  OAuthClientReadError,
  PluginRefusedError,
  type PluginStoreOptions,
  TokenRefusedError,
  type Transaction,
} from "./types";

export type OAuthClientHelperDeps = {
  options: PluginStoreOptions;
  registerClient: NonNullable<PluginStoreOptions["registerClient"]>;
  requireServer: (
    serverId: string,
  ) => Promise<{ entry: CatalogueEntry | null }>;
};

export function createOAuthClientHelpers(deps: OAuthClientHelperDeps) {
  const { options, registerClient, requireServer } = deps;
  const { database, auditStore, credentials, encryptionKey } = options;

  async function secretFor(
    credentialId: string,
    onRevoked: string,
  ): Promise<string> {
    try {
      return await decryptCredentialForUse(
        encryptionKey,
        credentials,
        credentialId,
      );
    } catch (error) {
      if (error instanceof CredentialUnusableError) {
        throw new PluginRefusedError(onRevoked, null);
      }
      throw error;
    }
  }

  async function rotateConnectionToken(
    input: { credentialId: string; refreshToken: string },
    executor?: CredentialExecutor,
  ): Promise<void> {
    await credentials.updateSecret(
      input.credentialId,
      await encryptSecret(encryptionKey, input.refreshToken),
      executor,
    );
  }

  const oauthClientKey = (serverId: string) => ({
    kind: "mcp_oauth_client" as const,
    provider: serverId,
    keyId: `oauth-client-${serverId}`,
  });

  async function readClient(
    serverId: string,
    work: () => Promise<OAuthClient | null>,
  ): Promise<OAuthClient | null> {
    try {
      return await work();
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "mcp-oauth-client-read-failed",
          server: serverId,
          error: error instanceof Error ? error.name : "UnknownError",
        }),
      );
      throw new OAuthClientReadError();
    }
  }

  function clientFromStoredJson(plaintext: string): OAuthClient | null {
    try {
      const parsed: unknown = JSON.parse(plaintext);
      return isUsableClient(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  async function withOAuthClientLock<T>(
    serverId: string,
    work: (transaction: Transaction) => Promise<T>,
  ): Promise<T> {
    return database.transaction(async (transaction) => {
      await transaction.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`oauth-client-${serverId}`}))`,
      );
      return work(transaction);
    });
  }

  async function heldOAuthClient(
    transaction: Transaction,
    serverId: string,
  ): Promise<OAuthClient | null> {
    return readClient(serverId, async () => {
      const [server] = await transaction
        .select({ credentialId: mcpServers.credentialId })
        .from(mcpServers)
        .where(eq(mcpServers.id, serverId))
        .limit(1);
      if (!server?.credentialId) return null;
      const [held] = await transaction
        .select({
          encryptedValue: credentialRows.encryptedValue,
          revokedAt: credentialRows.revokedAt,
        })
        .from(credentialRows)
        .where(eq(credentialRows.id, server.credentialId))
        .limit(1);
      if (!held || held.revokedAt) return null;
      return clientFromStoredJson(
        await decryptSecret(encryptionKey, held.encryptedValue),
      );
    });
  }

  async function writeOAuthClient(
    input: { serverId: string; client: OAuthClient },
    transaction: Transaction,
  ): Promise<{ replaced: boolean }> {
    const key = oauthClientKey(input.serverId);
    const value = {
      ...key,
      metadata: { server: input.serverId, clientId: input.client.clientId },
      encryptedValue: await encryptSecret(
        encryptionKey,
        JSON.stringify(input.client),
      ),
    };
    const live = await credentials.findLiveByKey(key, transaction);
    const stored = live
      ? await credentials.rotate(
          { ...value, previousCredentialId: live.id },
          transaction,
        )
      : await credentials.create(value, transaction);
    await transaction
      .update(mcpServers)
      .set({ credentialId: stored.id, updatedAt: new Date() })
      .where(eq(mcpServers.id, input.serverId));
    return { replaced: live !== null };
  }

  async function recordClientRegistered(
    input: { serverId: string; client: OAuthClient; by: string },
    replaced: boolean,
  ): Promise<void> {
    await recordAuditEvent(auditStore, {
      eventType: "mcp.oauth_client_registered",
      targetType: "mcp_server",
      targetId: input.serverId,
      payload: {
        actor: input.by,
        server: input.serverId,
        clientId: input.client.clientId,
        replaced,
      },
    });
  }

  async function persistOAuthClient(input: {
    serverId: string;
    client: OAuthClient;
    by: string;
  }): Promise<void> {
    const { entry } = await requireServer(input.serverId);
    if (entry?.auth.kind !== "user-oauth") {
      throw new CustomServerRefusedError(
        `${input.serverId} is not reached with an OAuth client.`,
      );
    }
    const { replaced } = await withOAuthClientLock(
      input.serverId,
      (transaction) =>
        writeOAuthClient(
          { serverId: input.serverId, client: input.client },
          transaction,
        ),
    );
    await recordClientRegistered(input, replaced);
  }

  async function storedOAuthClient(
    serverId: string,
  ): Promise<OAuthClient | null> {
    return readClient(serverId, async () => {
      const [row] = await database
        .select({ credentialId: mcpServers.credentialId })
        .from(mcpServers)
        .where(eq(mcpServers.id, serverId))
        .limit(1);
      if (!row?.credentialId) return null;
      let plaintext: string;
      try {
        plaintext = await decryptCredentialForUse(
          encryptionKey,
          credentials,
          row.credentialId,
        );
      } catch (error) {
        if (error instanceof CredentialUnusableError) return null;
        throw error;
      }
      return clientFromStoredJson(plaintext);
    });
  }

  async function swapUserCredential(input: {
    serverId: string;
    userId: string;
    refreshToken: string;
    scope: string;
    accountLabel?: string | null;
  }): Promise<{ replaced: boolean }> {
    const key = {
      kind: "mcp_user_token" as const,
      provider: input.serverId,
      keyId: input.userId,
    };
    const label = sanitizeAccountLabel(input.accountLabel);
    const value = {
      ...key,
      metadata: {
        server: input.serverId,
        scope: input.scope,
        ...(label ? { accountLabel: label } : {}),
      },
      encryptedValue: await encryptSecret(encryptionKey, input.refreshToken),
    };
    return database.transaction(async (transaction) => {
      const live = await credentials.findLiveByKey(key, transaction);
      const stored = live
        ? await credentials.rotate(
            { ...value, previousCredentialId: live.id },
            transaction,
          )
        : await credentials.create(value, transaction);
      await transaction
        .insert(mcpUserCredentials)
        .values({
          serverId: input.serverId,
          userId: input.userId,
          credentialId: stored.id,
          scope: input.scope,
        })
        .onConflictDoUpdate({
          target: [mcpUserCredentials.serverId, mcpUserCredentials.userId],
          set: {
            credentialId: stored.id,
            scope: input.scope,
            updatedAt: new Date(),
          },
        });
      return { replaced: live !== null };
    });
  }

  async function refuseAndReplaceEvictedClient(input: {
    error: unknown;
    clientRegisteredAt: Date | null;
    registrationUrl: string | undefined;
    serverId: string;
    refusal: string;
  }): Promise<never> {
    const { error, registrationUrl, serverId } = input;
    const code = error instanceof TokenRefusedError ? error.code : null;
    const { redirectUri } = options;
    if (code !== INVALID_CLIENT || !registrationUrl || !redirectUri) {
      throw error;
    }
    if (
      input.clientRegisteredAt &&
      Date.now() - input.clientRegisteredAt.getTime() <
        CLIENT_REREGISTRATION_BACKOFF_MS
    ) {
      throw error;
    }
    const fresh = await registerClient({ registrationUrl, redirectUri });
    if (!fresh) throw error;
    await persistOAuthClient({ serverId, client: fresh, by: "deployment" });
    throw new PluginRefusedError(input.refusal, null);
  }

  return {
    secretFor,
    rotateConnectionToken,
    oauthClientKey,
    withOAuthClientLock,
    heldOAuthClient,
    writeOAuthClient,
    recordClientRegistered,
    persistOAuthClient,
    storedOAuthClient,
    swapUserCredential,
    refuseAndReplaceEvictedClient,
  };
}
