import { randomBytes } from "node:crypto";
import type { BackgroundAgentDriverId } from "@openbot/shared/background-agents";
import { and, eq, isNull } from "drizzle-orm";
import {
  hashCallbackToken,
  mintBackgroundCallbackToken,
} from "../../agents/callback-token";
import { type AuditStore, recordAuditEvent } from "../../audit";
import { type CredentialExecutor, encryptSecret } from "../../credentials";
import { backgroundAgents } from "../../db/schema";
import type { BgAgentActor } from "../actor-types";
import { loadManageableRow } from "./row-helpers";
import {
  BG_AGENT_CREDENTIAL_PROVIDERS,
  type BgAgentCredentialSlot,
  type BgAgentRegistryStoreDeps,
} from "./types";

export type CredentialAuditEvent = {
  eventType: "credential.created" | "credential.rotated" | "credential.revoked";
  id: string;
  slot: BgAgentCredentialSlot;
};

type SlotValues = {
  outbound: string | null | undefined;
  webhook: string | null | undefined;
  device_key: string | null | undefined;
};

type CurrentSlotIds = {
  outbound: string | null;
  webhook: string | null;
  device_key: string | null;
};

export async function recordCredentialAuditEvents(
  auditStore: AuditStore,
  actorId: string,
  backgroundAgentId: string,
  events: readonly CredentialAuditEvent[],
): Promise<void> {
  for (const ev of events) {
    await recordAuditEvent(auditStore, {
      eventType: ev.eventType,
      targetType: "credential",
      targetId: ev.id,
      actorUserId: actorId,
      payload: {
        kind: "agent",
        provider: BG_AGENT_CREDENTIAL_PROVIDERS[ev.slot],
        backgroundAgentId,
      },
    });
  }
}

async function auditTokenAction(
  auditStore: AuditStore,
  actorId: string,
  agentId: string,
  target: "callback_token" | "webhook_secret",
  action: "rotate" | "revoke",
) {
  await recordAuditEvent(auditStore, {
    eventType: "bg_agent.token_rotated",
    targetType: "background_agent",
    targetId: agentId,
    actorUserId: actorId,
    payload: { target, action },
  });
}

export async function upsertVaultSlot(
  deps: BgAgentRegistryStoreDeps,
  tx: CredentialExecutor,
  agentId: string,
  slot: BgAgentCredentialSlot,
  driver: BackgroundAgentDriverId,
  plaintext: string,
  currentCredentialId: string | null,
): Promise<{ id: string; rotated: boolean }> {
  const provider = BG_AGENT_CREDENTIAL_PROVIDERS[slot];
  const base = {
    kind: "agent" as const,
    provider,
    keyId: agentId,
    encryptedValue: await encryptSecret(deps.encryptionKey, plaintext),
    metadata: { backgroundAgentId: agentId, slot, driver },
  };
  const existingLive =
    currentCredentialId &&
    (await deps.credentialStore.isLive(currentCredentialId, tx))
      ? { id: currentCredentialId }
      : await deps.credentialStore.findLiveByKey(
          { kind: "agent", provider, keyId: agentId },
          tx,
        );

  if (existingLive) {
    const rotated = await deps.credentialStore.rotate(
      { ...base, previousCredentialId: existingLive.id },
      tx,
    );
    return { id: rotated.id, rotated: true };
  }
  const created = await deps.credentialStore.create(base, tx);
  return { id: created.id, rotated: false };
}

export async function revokeVaultSlot(
  deps: BgAgentRegistryStoreDeps,
  tx: CredentialExecutor,
  agentId: string,
  slot: BgAgentCredentialSlot,
  currentCredentialId: string | null,
): Promise<string[]> {
  const revokedIds: string[] = [];
  const provider = BG_AGENT_CREDENTIAL_PROVIDERS[slot];

  if (
    currentCredentialId &&
    (await deps.credentialStore.isLive(currentCredentialId, tx))
  ) {
    await deps.credentialStore.revoke(currentCredentialId, tx);
    revokedIds.push(currentCredentialId);
  }
  const strayLive = await deps.credentialStore.findLiveByKey(
    { kind: "agent", provider, keyId: agentId },
    tx,
  );
  if (strayLive && !revokedIds.includes(strayLive.id)) {
    await deps.credentialStore.revoke(strayLive.id, tx);
    revokedIds.push(strayLive.id);
  }
  return revokedIds;
}

export async function applyAllVaultSlots(
  deps: BgAgentRegistryStoreDeps,
  tx: CredentialExecutor,
  agentId: string,
  driver: BackgroundAgentDriverId,
  values: SlotValues,
  current: CurrentSlotIds,
  events: CredentialAuditEvent[],
) {
  const applyOne = async (
    slot: BgAgentCredentialSlot,
    value: string | null | undefined,
    currentId: string | null,
  ): Promise<string | null> => {
    if (value === undefined) return currentId;
    if (value === null) {
      const revoked = await revokeVaultSlot(deps, tx, agentId, slot, currentId);
      for (const id of revoked) {
        events.push({ eventType: "credential.revoked", id, slot });
      }
      return null;
    }
    const res = await upsertVaultSlot(
      deps,
      tx,
      agentId,
      slot,
      driver,
      value,
      currentId,
    );
    events.push({
      eventType: res.rotated ? "credential.rotated" : "credential.created",
      id: res.id,
      slot,
    });
    return res.id;
  };

  return {
    outboundCredentialId: await applyOne(
      "outbound",
      values.outbound,
      current.outbound,
    ),
    webhookSecretCredentialId: await applyOne(
      "webhook",
      values.webhook,
      current.webhook,
    ),
    deviceCredentialId: await applyOne(
      "device_key",
      values.device_key,
      current.device_key,
    ),
  };
}

export function createCredentialActions(deps: BgAgentRegistryStoreDeps) {
  const { database, auditStore } = deps;
  const activeAgentFilter = (id: string) =>
    and(eq(backgroundAgents.id, id), isNull(backgroundAgents.deletedAt));

  return {
    async rotateCallbackToken(
      actor: BgAgentActor,
      id: string,
    ): Promise<{ callbackToken: string; issuedAt: string }> {
      await loadManageableRow(database, actor, id);
      const callbackToken = mintBackgroundCallbackToken();
      const issuedAt = new Date();
      await database
        .update(backgroundAgents)
        .set({
          callbackTokenHash: hashCallbackToken(callbackToken),
          callbackTokenIssuedAt: issuedAt,
          updatedAt: issuedAt,
        })
        .where(activeAgentFilter(id));
      await auditTokenAction(
        auditStore,
        actor.id,
        id,
        "callback_token",
        "rotate",
      );
      return { callbackToken, issuedAt: issuedAt.toISOString() };
    },

    async revokeCallbackToken(actor: BgAgentActor, id: string): Promise<void> {
      await loadManageableRow(database, actor, id);
      await database
        .update(backgroundAgents)
        .set({
          callbackTokenHash: null,
          callbackTokenIssuedAt: null,
          updatedAt: new Date(),
        })
        .where(activeAgentFilter(id));
      await auditTokenAction(
        auditStore,
        actor.id,
        id,
        "callback_token",
        "revoke",
      );
    },

    async rotateWebhookSecret(
      actor: BgAgentActor,
      id: string,
      providedSecret?: string,
    ): Promise<{ webhookSecret: string; issuedAt: string }> {
      const existing = await loadManageableRow(database, actor, id);
      const webhookSecret =
        providedSecret?.trim() ||
        `whsec_${randomBytes(32).toString("base64url")}`;
      const now = new Date();

      const credResult = await database.transaction(async (tx) => {
        const res = await upsertVaultSlot(
          deps,
          tx,
          id,
          "webhook",
          existing.driver,
          webhookSecret,
          existing.webhookSecretCredentialId,
        );
        await tx
          .update(backgroundAgents)
          .set({ webhookSecretCredentialId: res.id, updatedAt: now })
          .where(activeAgentFilter(id));
        return res;
      });

      await recordCredentialAuditEvents(auditStore, actor.id, id, [
        {
          eventType: credResult.rotated
            ? "credential.rotated"
            : "credential.created",
          id: credResult.id,
          slot: "webhook",
        },
      ]);
      await auditTokenAction(
        auditStore,
        actor.id,
        id,
        "webhook_secret",
        "rotate",
      );
      return { webhookSecret, issuedAt: now.toISOString() };
    },

    async revokeWebhookSecret(actor: BgAgentActor, id: string): Promise<void> {
      const existing = await loadManageableRow(database, actor, id);

      const revokedIds = await database.transaction(async (tx) => {
        const ids = await revokeVaultSlot(
          deps,
          tx,
          id,
          "webhook",
          existing.webhookSecretCredentialId,
        );
        await tx
          .update(backgroundAgents)
          .set({ webhookSecretCredentialId: null, updatedAt: new Date() })
          .where(activeAgentFilter(id));
        return ids;
      });

      await recordCredentialAuditEvents(
        auditStore,
        actor.id,
        id,
        revokedIds.map((credId) => ({
          eventType: "credential.revoked" as const,
          id: credId,
          slot: "webhook" as const,
        })),
      );
      await auditTokenAction(
        auditStore,
        actor.id,
        id,
        "webhook_secret",
        "revoke",
      );
    },
  };
}
