import { and, asc, eq } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import { CredentialRefusedError, decryptSecret } from "../../credentials";
import {
  credentials as credentialRows,
  mcpServers,
  mcpUserCredentials,
} from "../../db/schema";
import { catalogueEntry } from "../catalogue";
import { sanitizeAccountLabel } from "../oauth";
import {
  parseTokenSet,
  type RemoteTokenSet,
  registerRemoteClient,
  remoteOAuthAuth,
  serializeTokenSet,
} from "../remote-oauth";
import type { StoreContext } from "./context";
import { iso } from "./tool-helpers";
import type { OAuthClient } from "./types";

export class OAuthConnectionsRepo {
  constructor(private readonly ctx: StoreContext) {}

  registerOAuthClient(input: {
    serverId: string;
    client: OAuthClient;
    by: string;
  }) {
    return this.ctx.persistOAuthClient(input);
  }

  oauthClientFor(serverId: string) {
    return this.ctx.storedOAuthClient(serverId);
  }

  async ensureOAuthClient(
    serverId: string,
    by: string,
  ): Promise<OAuthClient | null> {
    const stored = await this.ctx.storedOAuthClient(serverId);
    if (stored) return stored;
    const { entry, row } = await this.ctx.requireServer(serverId);
    const remote = !entry && row.oauth ? row.oauth : null;
    if (remote) {
      if (!this.ctx.options.redirectUri) return null;
      const remoteRedirect = this.ctx.options.redirectUri;
      const outcome = await this.ctx.withOAuthClientLock(
        serverId,
        async (transaction) => {
          const held = await this.ctx.heldOAuthClient(transaction, serverId);
          if (held) return { client: held, registered: false, replaced: false };
          const registered = await registerRemoteClient({
            config: remote,
            redirectUri: remoteRedirect,
            serverTitle: row.title,
          });
          const { replaced } = await this.ctx.writeOAuthClient(
            { serverId, client: registered },
            transaction,
          );
          return { client: registered, registered: true, replaced };
        },
      );
      if (outcome?.registered) {
        await this.ctx.recordClientRegistered(
          { serverId, client: outcome.client, by },
          outcome.replaced,
        );
      }
      return outcome?.client ?? null;
    }
    if (
      entry?.auth.kind !== "user-oauth" ||
      entry.auth.clientRegistration !== "dynamic" ||
      !entry.auth.registrationUrl ||
      !this.ctx.options.redirectUri
    ) {
      return null;
    }
    const { registrationUrl } = entry.auth;
    const { redirectUri } = this.ctx.options;
    const outcome = await this.ctx.withOAuthClientLock(
      serverId,
      async (transaction) => {
        const held = await this.ctx.heldOAuthClient(transaction, serverId);
        if (held) return { client: held, registered: false, replaced: false };
        const registered = await this.ctx.registerClient({
          registrationUrl,
          redirectUri,
        });
        if (!registered) return null;
        const { replaced } = await this.ctx.writeOAuthClient(
          { serverId, client: registered },
          transaction,
        );
        return { client: registered, registered: true, replaced };
      },
    );
    if (!outcome) return null;
    if (outcome.registered) {
      await this.ctx.recordClientRegistered(
        { serverId, client: outcome.client, by },
        outcome.replaced,
      );
    }
    return outcome.client;
  }

  async recordConnection(input: {
    serverId: string;
    userId: string;
    refreshToken: string;
    scope: string;
    accountLabel?: string | null;
  }): Promise<void> {
    const { replaced } = await this.ctx.swapUserCredential(input);
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "mcp.account_connected",
      targetType: "mcp_server",
      targetId: input.serverId,
      payload: {
        actor: input.userId,
        server: input.serverId,
        scope: input.scope,
        reconnected: replaced,
      },
    });
  }

  async recordRemoteConnection(input: {
    serverId: string;
    userId: string;
    tokens: RemoteTokenSet;
    scope: string;
    accountLabel?: string | null;
  }): Promise<void> {
    const { replaced } = await this.ctx.swapUserCredential({
      serverId: input.serverId,
      userId: input.userId,
      refreshToken: serializeTokenSet(input.tokens),
      scope: input.scope,
      accountLabel: input.accountLabel,
    });
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "mcp.account_connected",
      targetType: "mcp_server",
      targetId: input.serverId,
      payload: {
        actor: input.userId,
        server: input.serverId,
        scope: input.scope,
        reconnected: replaced,
      },
    });
  }

  async recordOAuthClientReadFailure(input: {
    serverId: string;
    actorId: string;
  }): Promise<void> {
    await recordAuditEvent(this.ctx.auditStore, {
      eventType: "mcp.oauth_client_read_failed",
      targetType: "mcp_server",
      targetId: input.serverId,
      actorUserId: input.actorId,
      payload: {
        server: input.serverId,
        operation: "connect",
        reason: "credential_read_failed",
      },
    });
  }

  async connectionsFor(userId: string): Promise<
    {
      serverId: string;
      scope: string;
      connectedAt: string;
      revoked: boolean;
      accountLabel: string | null;
      canDisconnect: boolean;
    }[]
  > {
    const rows = await this.ctx.database
      .select({
        serverId: mcpUserCredentials.serverId,
        scope: mcpUserCredentials.scope,
        connectedAt: mcpUserCredentials.connectedAt,
        revokedAt: credentialRows.revokedAt,
        metadata: credentialRows.metadata,
      })
      .from(mcpUserCredentials)
      .innerJoin(
        credentialRows,
        eq(credentialRows.id, mcpUserCredentials.credentialId),
      )
      .where(eq(mcpUserCredentials.userId, userId))
      .orderBy(asc(mcpUserCredentials.serverId));
    return rows.map((row) => {
      const meta =
        row.metadata &&
        typeof row.metadata === "object" &&
        !Array.isArray(row.metadata)
          ? (row.metadata as Record<string, unknown>)
          : null;
      return {
        serverId: row.serverId,
        scope: row.scope,
        connectedAt: iso(row.connectedAt) ?? "",
        revoked: row.revokedAt !== null,
        accountLabel: sanitizeAccountLabel(meta?.accountLabel),
        canDisconnect: row.revokedAt === null,
      };
    });
  }

  async disconnectUserOAuth(input: {
    serverId: string;
    userId: string;
    by: string;
    reason?: "self" | "admin";
  }): Promise<{ vendorRevocationRequested: boolean }> {
    if (!input.userId) return { vendorRevocationRequested: false };
    const { database, credentials, encryptionKey, auditStore, revokeToken } =
      this.ctx;
    const entry = catalogueEntry(input.serverId);
    const [serverRow] = await database
      .select({ id: mcpServers.id, oauth: mcpServers.oauth })
      .from(mcpServers)
      .where(eq(mcpServers.id, input.serverId))
      .limit(1);
    const isRemote = !entry && Boolean(serverRow?.oauth);
    const revokeUrl =
      entry?.auth.kind === "user-oauth"
        ? entry.auth.revokeUrl
        : serverRow?.oauth
          ? remoteOAuthAuth(serverRow.oauth).revokeUrl
          : "";
    const [held] = await database
      .select({
        credentialId: mcpUserCredentials.credentialId,
        encryptedValue: credentialRows.encryptedValue,
        revokedAt: credentialRows.revokedAt,
      })
      .from(mcpUserCredentials)
      .innerJoin(
        credentialRows,
        and(
          eq(credentialRows.id, mcpUserCredentials.credentialId),
          eq(credentialRows.kind, "mcp_user_token"),
          eq(credentialRows.provider, input.serverId),
          eq(credentialRows.keyId, input.userId),
        ),
      )
      .where(
        and(
          eq(mcpUserCredentials.serverId, input.serverId),
          eq(mcpUserCredentials.userId, input.userId),
        ),
      )
      .limit(1);

    let vendorRevocationRequested = false;
    if (held && !held.revokedAt && revokeUrl) {
      try {
        const decrypted = await decryptSecret(
          encryptionKey,
          held.encryptedValue,
        );
        let token = "";
        let tokenTypeHint: "refresh_token" | "access_token" = "refresh_token";
        if (isRemote) {
          const set = parseTokenSet(decrypted);
          if (set?.refreshToken) {
            token = set.refreshToken;
            tokenTypeHint = "refresh_token";
          } else if (set?.accessToken) {
            token = set.accessToken;
            tokenTypeHint = "access_token";
          }
        } else {
          token = decrypted;
          tokenTypeHint = "refresh_token";
        }
        if (token) {
          const client = await this.ctx
            .storedOAuthClient(input.serverId)
            .catch(() => null);
          vendorRevocationRequested = await revokeToken({
            revokeUrl,
            token,
            tokenTypeHint,
            ...(client
              ? {
                  clientId: client.clientId,
                  clientSecret: client.clientSecret,
                  authMethod: client.authMethod,
                }
              : {}),
          });
        }
      } catch {
        vendorRevocationRequested = false;
      }
    }

    let deletedRow = false;
    let revokedCredential = false;
    await database.transaction(async (transaction) => {
      const revokeIfLive = async (credentialId: string): Promise<boolean> => {
        try {
          await credentials.revoke(credentialId, transaction);
          return true;
        } catch (error) {
          if (error instanceof CredentialRefusedError) return false;
          throw error;
        }
      };
      if (held) {
        const deleted = await transaction
          .delete(mcpUserCredentials)
          .where(
            and(
              eq(mcpUserCredentials.serverId, input.serverId),
              eq(mcpUserCredentials.userId, input.userId),
              eq(mcpUserCredentials.credentialId, held.credentialId),
            ),
          )
          .returning({ serverId: mcpUserCredentials.serverId });
        deletedRow = deleted.length > 0;
        if (!held.revokedAt && (await revokeIfLive(held.credentialId))) {
          revokedCredential = true;
        }
      }
      if (!held || deletedRow) {
        const strayLive = await credentials.findLiveByKey(
          {
            kind: "mcp_user_token",
            provider: input.serverId,
            keyId: input.userId,
          },
          transaction,
        );
        if (strayLive && (await revokeIfLive(strayLive.id))) {
          revokedCredential = true;
        }
      }
    });
    if (deletedRow || revokedCredential) {
      await recordAuditEvent(auditStore, {
        eventType: "mcp.account_disconnected",
        targetType: "mcp_server",
        targetId: input.serverId,
        actorUserId: input.by,
        payload: {
          actor: input.by,
          server: input.serverId,
          owner: input.userId,
          reason: input.reason ?? "self",
          vendorRevocationRequested,
        },
      });
    }
    return { vendorRevocationRequested };
  }
}
