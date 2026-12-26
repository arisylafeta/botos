import { connectAppRefusal } from "@openbot/shared/connect-prompt";
import { and, eq } from "drizzle-orm";
import type { EntraRefusal } from "../../auth/entra-refusal";
import { decryptSecret } from "../../credentials";
import {
  credentials as credentialRows,
  mcpUserCredentials,
} from "../../db/schema";
import {
  accessTokenLive,
  parseTokenSet,
  RemoteGrantEndedError,
  type RemoteOAuthConfig,
  type RemoteTokenSet,
  refreshRemoteTokens,
  serializeTokenSet,
} from "../remote-oauth";
import type { OAuthClient, PluginStoreOptions } from "./types";
import { PluginRefusedError } from "./types";

export function entraRefusal(reason: EntraRefusal, title: string): string {
  switch (reason) {
    case "not-admitted":
      return `You no longer have access to Supabots, so ${title} wasn't used.`;
    case "no-sign-in":
      return `${title} uses your Microsoft account, and Supabots doesn't have your Microsoft sign-in. Sign in to Supabots with Microsoft in the browser once, then ask again.`;
    case "sign-in-expired":
      return `Your Microsoft sign-in has expired, so ${title} wasn't used. Sign in with Microsoft again and ask again.`;
    case "no-consent":
      return `An admin hasn't given Supabots access to ${title} in Microsoft Entra. Ask an admin to grant it.`;
    case "no-api-consent":
      return `Supabots doesn't have consent for its own API in Microsoft Entra, so it can't reach ${title} as you. Ask an admin to grant it.`;
    case "no-api":
      return `Supabots isn't set up in Microsoft Entra to reach ${title} as you. Ask an admin to expose Supabots' API there.`;
    case "refused":
      return `Microsoft wouldn't let Supabots reach ${title} as you. Try again, or ask an admin if it keeps happening.`;
  }
}

export async function resolveRemoteAccessToken(
  deps: {
    options: PluginStoreOptions;
    serialized: <T>(key: string, work: () => Promise<T>) => Promise<T>;
    storedOAuthClient: (serverId: string) => Promise<OAuthClient | null>;
    rotateConnectionToken: (input: {
      credentialId: string;
      refreshToken: string;
    }) => Promise<void>;
  },
  row: { id: string; title: string },
  config: RemoteOAuthConfig,
  actorId: string,
): Promise<string> {
  const { database, credentials, encryptionKey } = deps.options;
  const { title } = row;
  if (!actorId) {
    throw new PluginRefusedError(
      `${title} answers as the person asking, and this run is not attributed to anybody.`,
      null,
    );
  }
  const reconnect = (message: string) =>
    new PluginRefusedError(
      connectAppRefusal({
        serverId: row.id,
        title,
        message,
        reason: "reconnect",
        at: new Date().toISOString(),
      }),
      null,
    );
  return deps.serialized(`${row.id}:${actorId}`, async () => {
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
          title,
          message: `You have not connected your ${title} account. Connect it and ask again.`,
        }),
        null,
      );
    }
    const [locked] = await database
      .select({
        encryptedValue: credentialRows.encryptedValue,
        revokedAt: credentialRows.revokedAt,
      })
      .from(credentialRows)
      .where(eq(credentialRows.id, held.credentialId))
      .limit(1);
    if (!locked || locked.revokedAt) {
      throw reconnect(`Your ${title} access was withdrawn. Connect it again.`);
    }
    const set = parseTokenSet(
      await decryptSecret(encryptionKey, locked.encryptedValue),
    );
    if (!set) {
      throw reconnect(
        `${title} needs connecting again. Reconnect it and ask again.`,
      );
    }
    if (accessTokenLive(set)) return set.accessToken;
    const client = await deps.storedOAuthClient(row.id);
    if (!client) {
      throw reconnect(
        `${title} needs connecting again. Reconnect it and ask again.`,
      );
    }
    let fresh: RemoteTokenSet;
    try {
      fresh = await refreshRemoteTokens({ config, client, set });
    } catch (error) {
      if (error instanceof RemoteGrantEndedError) {
        await credentials.revoke(held.credentialId);
        throw reconnect(
          `Your ${title} sign-in has ended, so this wasn't done. Reconnect it and ask again.`,
        );
      }
      throw new PluginRefusedError(
        `Couldn't reach ${title} to renew your sign-in. Try again in a moment.`,
        null,
      );
    }
    await deps.rotateConnectionToken({
      credentialId: held.credentialId,
      refreshToken: serializeTokenSet(fresh),
    });
    return fresh.accessToken;
  });
}
