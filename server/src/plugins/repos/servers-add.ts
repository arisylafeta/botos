import { eq } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import { encryptSecret } from "../../credentials";
import { mcpServers } from "../../db/schema";
import {
  catalogueEntry,
  customUrlRefusal,
  resolveServerUrl,
  serverCredentialKind,
} from "../catalogue";
import type { RemoteOAuthConfig } from "../remote-oauth";
import type { StoreContext } from "./context";
import type { AddServerCallbacks } from "./servers-add-brokered";
import { initiatedBy } from "./tool-helpers";
import {
  BROKERED_ID_PREFIXES,
  BROKERED_SCREEN_NAMES,
  CatalogueEntryUnknownError,
  CustomServerRefusedError,
  MEMORY_TOOLS_SERVER,
  type ServerRecord,
} from "./types";

export type { AddServerCallbacks };

export async function addCatalogueServer(
  ctx: StoreContext,
  cb: AddServerCallbacks,
  input: {
    key: string;
    instanceHost?: string;
    credentialId?: string;
    by: string;
  },
): Promise<ServerRecord> {
  const resolved = resolveServerUrl(input.key, input.instanceHost);
  if (!resolved) throw new CatalogueEntryUnknownError(input.key);
  const credentialId = input.credentialId?.trim() || undefined;
  if (credentialId) {
    await ctx.requireCredentialOfKind(
      resolved.entry.title,
      resolved.entry.key,
      credentialId,
      serverCredentialKind(resolved.entry),
    );
  }
  const [existing] = await ctx.database
    .select({
      provenance: mcpServers.provenance,
      url: mcpServers.url,
      authScheme: mcpServers.authScheme,
    })
    .from(mcpServers)
    .where(eq(mcpServers.id, resolved.entry.key));
  ctx.requireNotBrokered(resolved.entry.key, existing);
  await ctx.database
    .insert(mcpServers)
    .values({
      id: resolved.entry.key,
      title: resolved.entry.title,
      vendor: resolved.entry.vendor,
      url: resolved.url,
      credentialId: credentialId ?? null,
      addedBy: input.by,
    })
    .onConflictDoUpdate({
      target: mcpServers.id,
      set: {
        url: resolved.url,
        title: resolved.entry.title,
        vendor: resolved.entry.vendor,
        provenance: "first-party",
        ...(credentialId ? { credentialId } : {}),
        addedBy: input.by,
        updatedAt: new Date(),
      },
    });
  await recordAuditEvent(ctx.auditStore, {
    eventType: "configuration.changed",
    targetType: "mcp_server",
    targetId: resolved.entry.key,
    ...initiatedBy(input.by),
    payload: {
      actor: input.by,
      change: "mcp_server_added",
      server: resolved.entry.key,
      url: resolved.url,
    },
  });
  await cb.refreshTools(resolved.entry.key);
  const added = (await cb.listServers()).find(
    (server) => server.id === resolved.entry.key,
  );
  if (!added) throw new CatalogueEntryUnknownError(input.key);
  return added;
}

export async function storeServerKeyRecord(
  ctx: StoreContext,
  input: { serverId: string; token: string },
): Promise<string> {
  const key = {
    kind: "mcp" as const,
    provider: input.serverId,
    keyId: `mcp-${input.serverId}`,
  };
  const value = {
    ...key,
    metadata: { server: input.serverId },
    encryptedValue: await encryptSecret(ctx.encryptionKey, input.token.trim()),
  };
  return ctx.database.transaction(async (transaction) => {
    const live = await ctx.credentials.findLiveByKey(key, transaction);
    const stored = live
      ? await ctx.credentials.rotate(
          { ...value, previousCredentialId: live.id },
          transaction,
        )
      : await ctx.credentials.create(value, transaction);
    return stored.id;
  });
}

export async function addCustomServerRecord(
  ctx: StoreContext,
  cb: AddServerCallbacks,
  input: {
    id: string;
    title: string;
    url: string;
    credentialId?: string;
    entraScope?: string | null;
    by: string;
    actorId?: string;
    oauth?: RemoteOAuthConfig | null;
  },
): Promise<ServerRecord> {
  const refusal = customUrlRefusal(input.url);
  if (refusal) throw new CustomServerRefusedError(refusal);
  if (catalogueEntry(input.id)) {
    throw new CustomServerRefusedError(
      `${input.id} is the name of a server this deployment already knows. Choose another.`,
    );
  }
  if (input.id === MEMORY_TOOLS_SERVER) {
    throw new CustomServerRefusedError(
      `${input.id} is the name of Supabots' own memory tools. Choose another.`,
    );
  }
  for (const [screen] of BROKERED_SCREEN_NAMES) {
    if (input.id === screen) {
      throw new CustomServerRefusedError(
        `${screen} is the name of one of Supabots' own screens, so a server added there could never be opened. Choose another.`,
      );
    }
  }
  for (const { idPrefix } of BROKERED_ID_PREFIXES) {
    if (input.id.startsWith(idPrefix)) {
      throw new CustomServerRefusedError(
        `Names beginning ${idPrefix} are kept for the apps people connect through Supabots, so ${input.id} can't be used for a server added by URL. Choose another.`,
      );
    }
  }
  if (!/^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/.test(input.id)) {
    throw new CustomServerRefusedError(
      "A server name is lower-case letters, numbers and hyphens.",
    );
  }
  const credentialId = input.credentialId?.trim() || undefined;
  const [existing] = await ctx.database
    .select({
      url: mcpServers.url,
      credentialId: mcpServers.credentialId,
      provenance: mcpServers.provenance,
      authScheme: mcpServers.authScheme,
      entraScope: mcpServers.entraScope,
    })
    .from(mcpServers)
    .where(eq(mcpServers.id, input.id));
  const namedScope =
    input.entraScope === undefined
      ? undefined
      : input.entraScope?.trim() || null;
  const entraScope =
    (namedScope === undefined ? existing?.entraScope : namedScope) || undefined;
  if (input.oauth && (input.credentialId?.trim() || entraScope)) {
    throw new CustomServerRefusedError(
      "A server that signs each person in takes no token.",
    );
  }
  if (entraScope) {
    if (!ctx.options.entra) {
      throw new CustomServerRefusedError(
        "Microsoft sign-in isn't set up, so a server can't be reached as the signed-in person. Set MICROSOFT_OAUTH_CLIENT_ID and MICROSOFT_OAUTH_CLIENT_SECRET first.",
      );
    }
    if (input.credentialId?.trim()) {
      throw new CustomServerRefusedError(
        namedScope === undefined
          ? `${input.id} is reached as the signed-in person, so it takes no token. To reach it on a token, send entraScope as null with it.`
          : "A server reached as the signed-in person uses their Microsoft sign-in, so it takes no token.",
      );
    }
    if (/\s/.test(entraScope) || entraScope.length > 256) {
      throw new CustomServerRefusedError(
        "Give one Entra scope, for example api://hr-api/.default.",
      );
    }
  }
  ctx.requireNotBrokered(input.id, existing);
  if (
    existing &&
    existing.url !== input.url &&
    (existing.credentialId || credentialId)
  ) {
    throw new CustomServerRefusedError(
      `${input.id} is already here at a different address and holds a credential. Remove it and add it again, with the token the new address is meant to have.`,
    );
  }
  if (credentialId) {
    await ctx.requireCredentialOfKind(
      input.title,
      input.id,
      credentialId,
      "mcp",
    );
  }
  await ctx.database
    .insert(mcpServers)
    .values({
      id: input.id,
      title: input.title,
      vendor: new URL(input.url).hostname,
      url: input.url,
      provenance: "custom",
      credentialId: credentialId ?? null,
      entraScope: entraScope ?? null,
      oauth: input.oauth ?? null,
      addedBy: input.by,
    })
    .onConflictDoUpdate({
      target: mcpServers.id,
      set: {
        title: input.title,
        url: input.url,
        vendor: new URL(input.url).hostname,
        provenance: "custom",
        ...(credentialId ? { credentialId } : {}),
        ...(namedScope !== undefined ? { entraScope: namedScope } : {}),
        ...(input.oauth !== undefined ? { oauth: input.oauth } : {}),
        addedBy: input.by,
        updatedAt: new Date(),
      },
    });
  await recordAuditEvent(ctx.auditStore, {
    eventType: "configuration.changed",
    targetType: "mcp_server",
    targetId: input.id,
    payload: {
      actor: input.by,
      change: "mcp_server_added",
      server: input.id,
      url: input.url,
      provenance: "custom",
      ...(entraScope ? { reachedAs: "person", entraScope } : {}),
    },
  });
  const [stored] = await ctx.database
    .select({ oauth: mcpServers.oauth })
    .from(mcpServers)
    .where(eq(mcpServers.id, input.id));
  if (!stored?.oauth) {
    await cb.refreshTools(
      input.id,
      entraScope ? (input.actorId ?? "") : undefined,
    );
  }
  const added = (await cb.listServers()).find(
    (server) => server.id === input.id,
  );
  if (!added) throw new CatalogueEntryUnknownError(input.id);
  return added;
}
