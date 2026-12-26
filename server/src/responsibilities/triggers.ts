import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  type CredentialSecretReader,
  type CredentialStore,
  decryptSecret,
  encryptSecret,
} from "../credentials";
import type { Database } from "../db/client";
import {
  responsibilities,
  responsibilityTriggers,
} from "../db/schema/responsibilities";
import {
  GENERATED_SECRET,
  generateWebhookSecret,
  parseTriggerConfig,
  type ResolvedTrigger,
  SECRET_KINDS,
  type SlackAccess,
  slackAccessAllows,
  type TriggerConfig,
  type TriggerDirectory,
  type TriggerKind,
  type TriggerRecord,
} from "./trigger-schemas";
import {
  ResponsibilityNotFoundError,
  ResponsibilityRefusedError,
  type ResponsibilityStatus,
} from "./types";

export {
  fitPayload,
  generateWebhookSecret,
  MAX_EVENT_PAYLOAD,
  matchesFilter,
  parseTriggerConfig,
  type ResolvedTrigger,
  type SlackAccess,
  slackAccessAllows,
  sourceForKind,
  type TriggerConfig,
  type TriggerDirectory,
  type TriggerFilter,
  type TriggerKind,
  type TriggerRecord,
  triggerConfigSchema,
  triggerFilterSchema,
  triggerKinds,
} from "./trigger-schemas";

export function createTriggerStore(
  database: Database,
  vault: {
    store: CredentialStore;
    reader: CredentialSecretReader;
    encryptionKey: string;
  },
  options: { slackAccess?: () => SlackAccess | undefined } = {},
) {
  async function checkSlack(ownerUserId: string, config: TriggerConfig) {
    if (config.kind !== "slack") return;
    const refusal = await slackAccessAllows(
      options.slackAccess?.(),
      ownerUserId,
      config.teamId,
      config.channels,
    );
    if (refusal) throw new ResponsibilityRefusedError(refusal);
  }

  const columns = {
    id: responsibilityTriggers.id,
    responsibilityId: responsibilityTriggers.responsibilityId,
    kind: responsibilityTriggers.kind,
    config: responsibilityTriggers.config,
    credentialId: responsibilityTriggers.credentialId,
    enabled: responsibilityTriggers.enabled,
    createdAt: responsibilityTriggers.createdAt,
    updatedAt: responsibilityTriggers.updatedAt,
  };
  type Row = {
    id: string;
    responsibilityId: string;
    kind: TriggerKind;
    config: TriggerConfig;
    credentialId: string | null;
    enabled: boolean;
    createdAt: Date;
    updatedAt: Date;
  };
  const record = ({ credentialId, ...row }: Row): TriggerRecord => ({
    ...row,
    hasSecret: credentialId !== null,
  });

  async function ownedGoal(ownerUserId: string, responsibilityId: string) {
    const [goal] = await database
      .select({ id: responsibilities.id })
      .from(responsibilities)
      .where(
        and(
          eq(responsibilities.id, responsibilityId),
          eq(responsibilities.ownerUserId, ownerUserId),
        ),
      );
    if (!goal) throw new ResponsibilityNotFoundError();
  }

  async function ownedTrigger(ownerUserId: string, id: string) {
    const [row] = await database
      .select(columns)
      .from(responsibilityTriggers)
      .where(
        and(
          eq(responsibilityTriggers.id, id),
          eq(responsibilityTriggers.ownerUserId, ownerUserId),
        ),
      );
    if (!row) throw new ResponsibilityNotFoundError();
    return row;
  }

  function checkSecret(secret: string) {
    if (!secret.trim() || secret.length > 4096)
      throw new ResponsibilityRefusedError(
        "Supply a secret of 1–4096 characters.",
      );
    return secret.trim();
  }

  async function secretFor(credentialId: string | null) {
    if (!credentialId) return null;
    const credential = await vault.reader.readSecret(credentialId);
    if (!credential || credential.revokedAt) return null;
    return decryptSecret(vault.encryptionKey, credential.encryptedValue);
  }

  async function resolved(
    row: Row & { ownerUserId: string; status: ResponsibilityStatus },
  ): Promise<ResolvedTrigger> {
    return {
      id: row.id,
      ownerUserId: row.ownerUserId,
      responsibilityId: row.responsibilityId,
      responsibilityStatus: row.status,
      kind: row.kind,
      config: row.config,
      secret: await secretFor(row.credentialId),
      enabled: row.enabled,
      createdAt: row.createdAt,
    };
  }

  const resolvedColumns = {
    ...columns,
    ownerUserId: responsibilityTriggers.ownerUserId,
    status: responsibilities.status,
    agentId: responsibilities.agentId,
  };

  return {
    async list(
      ownerUserId: string,
      responsibilityId: string,
    ): Promise<TriggerRecord[]> {
      await ownedGoal(ownerUserId, responsibilityId);
      const rows = await database
        .select(columns)
        .from(responsibilityTriggers)
        .where(
          and(
            eq(responsibilityTriggers.ownerUserId, ownerUserId),
            eq(responsibilityTriggers.responsibilityId, responsibilityId),
          ),
        );
      return rows.map(record);
    },

    async create(
      ownerUserId: string,
      responsibilityId: string,
      input: { config: unknown; secret?: string },
    ): Promise<{ trigger: TriggerRecord; secret: string | null }> {
      const config = parseTriggerConfig(input.config);
      await ownedGoal(ownerUserId, responsibilityId);
      await checkSlack(ownerUserId, config);
      const id = randomUUID();
      const secret = GENERATED_SECRET.has(config.kind)
        ? generateWebhookSecret()
        : SECRET_KINDS.has(config.kind) && input.secret
          ? checkSecret(input.secret)
          : null;
      return database.transaction(async (transaction) => {
        const credential = secret
          ? await vault.store.create(
              {
                kind: "connector",
                provider: `${config.kind}-trigger`,
                keyId: id,
                metadata: { ownerUserId, responsibilityId },
                encryptedValue: await encryptSecret(
                  vault.encryptionKey,
                  secret,
                ),
              },
              transaction,
            )
          : null;
        const [row] = await transaction
          .insert(responsibilityTriggers)
          .values({
            id,
            ownerUserId,
            responsibilityId,
            kind: config.kind,
            config,
            credentialId: credential?.id ?? null,
          })
          .returning(columns);
        if (!row) throw new Error("Trigger creation returned no row.");
        return {
          trigger: record(row),
          secret: GENERATED_SECRET.has(config.kind) ? secret : null,
        };
      });
    },

    async update(ownerUserId: string, id: string, input: { config: unknown }) {
      const existing = await ownedTrigger(ownerUserId, id);
      const config = parseTriggerConfig(input.config);
      if (config.kind !== existing.kind)
        throw new ResponsibilityRefusedError(
          "A trigger cannot change kind. Add a new trigger.",
        );
      await checkSlack(ownerUserId, config);
      const [row] = await database
        .update(responsibilityTriggers)
        .set({ config, updatedAt: new Date() })
        .where(eq(responsibilityTriggers.id, id))
        .returning(columns);
      if (!row) throw new ResponsibilityNotFoundError();
      return record(row);
    },

    async setEnabled(ownerUserId: string, id: string, enabled: boolean) {
      await ownedTrigger(ownerUserId, id);
      const [row] = await database
        .update(responsibilityTriggers)
        .set({ enabled, updatedAt: new Date() })
        .where(eq(responsibilityTriggers.id, id))
        .returning(columns);
      if (!row) throw new ResponsibilityNotFoundError();
      return record(row);
    },

    async listForAgent(ownerUserId: string, agentId: string) {
      const rows = await database
        .select({ ...columns, title: responsibilities.title })
        .from(responsibilityTriggers)
        .innerJoin(
          responsibilities,
          eq(responsibilities.id, responsibilityTriggers.responsibilityId),
        )
        .where(
          and(
            eq(responsibilityTriggers.ownerUserId, ownerUserId),
            eq(responsibilities.agentId, agentId),
          ),
        );
      return rows.map(({ title, ...row }) => ({ ...record(row), title }));
    },

    async setSecret(
      ownerUserId: string,
      id: string,
      pasted?: string,
    ): Promise<{ trigger: TriggerRecord; secret: string | null }> {
      const existing = await ownedTrigger(ownerUserId, id);
      if (!SECRET_KINDS.has(existing.kind))
        throw new ResponsibilityRefusedError(
          "This trigger has no secret to rotate.",
        );
      const generated = GENERATED_SECRET.has(existing.kind);
      if (!generated && !pasted)
        throw new ResponsibilityRefusedError(
          "Paste the signing secret from the provider.",
        );
      const secret = generated
        ? generateWebhookSecret()
        : checkSecret(pasted ?? "");
      const encryptedValue = await encryptSecret(vault.encryptionKey, secret);
      return database.transaction(async (transaction) => {
        const value = {
          kind: "connector" as const,
          provider: `${existing.kind}-trigger`,
          keyId: id,
          metadata: {
            ownerUserId,
            responsibilityId: existing.responsibilityId,
          },
          encryptedValue,
        };
        const credential = existing.credentialId
          ? await vault.store.rotate(
              { ...value, previousCredentialId: existing.credentialId },
              transaction,
            )
          : await vault.store.create(value, transaction);
        const [row] = await transaction
          .update(responsibilityTriggers)
          .set({ credentialId: credential.id, updatedAt: new Date() })
          .where(eq(responsibilityTriggers.id, id))
          .returning(columns);
        if (!row) throw new ResponsibilityNotFoundError();
        return { trigger: record(row), secret: generated ? secret : null };
      });
    },

    async revealSecret(ownerUserId: string, id: string): Promise<string> {
      const existing = await ownedTrigger(ownerUserId, id);
      if (!GENERATED_SECRET.has(existing.kind))
        throw new ResponsibilityRefusedError(
          "Provider secrets are not shown again. Paste a new one to rotate.",
        );
      const secret = await secretFor(existing.credentialId);
      if (!secret)
        throw new ResponsibilityRefusedError(
          "This trigger has no live secret. Rotate it.",
        );
      return secret;
    },

    async remove(ownerUserId: string, id: string) {
      await database.transaction(async (transaction) => {
        const [row] = await transaction
          .select(columns)
          .from(responsibilityTriggers)
          .where(
            and(
              eq(responsibilityTriggers.id, id),
              eq(responsibilityTriggers.ownerUserId, ownerUserId),
            ),
          )
          .for("update");
        if (!row) throw new ResponsibilityNotFoundError();
        if (row.credentialId)
          await vault.store.revoke(row.credentialId, transaction);
        await transaction
          .delete(responsibilityTriggers)
          .where(eq(responsibilityTriggers.id, id));
      });
    },

    directory: {
      async resolve(id: string) {
        if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
        const [row] = await database
          .select(resolvedColumns)
          .from(responsibilityTriggers)
          .innerJoin(
            responsibilities,
            eq(responsibilities.id, responsibilityTriggers.responsibilityId),
          )
          .where(eq(responsibilityTriggers.id, id));
        return row ? resolved(row) : null;
      },
      async slackTriggers(teamId: string) {
        const rows = await database
          .select(resolvedColumns)
          .from(responsibilityTriggers)
          .innerJoin(
            responsibilities,
            eq(responsibilities.id, responsibilityTriggers.responsibilityId),
          )
          .where(eq(responsibilityTriggers.kind, "slack"));
        const matching = rows.filter(
          (row) => row.config.kind === "slack" && row.config.teamId === teamId,
        );
        return Promise.all(
          matching.map(async (row) => ({
            ...(await resolved(row)),
            agentId: row.agentId,
          })),
        );
      },
    } satisfies TriggerDirectory,
  };
}

export type TriggerStore = ReturnType<typeof createTriggerStore>;
