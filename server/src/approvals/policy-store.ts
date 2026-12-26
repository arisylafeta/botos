import { and, desc, eq, isNull, notExists, sql } from "drizzle-orm";
import {
  type AuditEventType,
  type AuditInitiator,
  createAuditStore,
  recordAuditEvent,
} from "../audit";
import type { Database } from "../db/client";
import {
  approvalConversationGrants as gr,
  approvalPreferences as pr,
  approvalRules as rl,
  approvalRequests as rq,
  approvalTeamRules as tr,
  approvalTeamSettings as ts,
} from "../db/schema/approvals";
import {
  channels as ch,
  intelligenceChannelMappings as mp,
} from "../db/schema/core";
import { workItems as wi } from "../db/schema/work";
import { currentEdition } from "../edition";
import type * as T from "./types";
import { ApprovalNotFoundError, targetSubject } from "./types";

const DP: T.ApprovalPreferences = {
  enabled: false,
  autoReview: false,
  hostCommands: "ask",
};
const DT: T.ApprovalTeamSettings = {
  enforceAutoReview: false,
  customRulesEnabled: true,
  hostCommandsCap: "allow",
  actionKinds: {},
};

export const now = () => sql`now()`;
export const must = <X>(rows: X[]) => {
  if (!rows[0]) throw new ApprovalNotFoundError();
  return rows[0];
};
export const ownReq = (u: string, id: string) =>
  and(eq(rq.ownerUserId, u), eq(rq.id, id));
export const ownRule = (u: string, id: string) =>
  and(eq(rl.ownerUserId, u), eq(rl.id, id), isNull(rl.revokedAt));
export const enqueueResume = async (
  tx: Pick<Database, "insert" | "execute">,
  u: string,
  id: string,
) => {
  await tx
    .insert(wi)
    .values({
      kind: "approval.resume",
      key: id,
      payload: { ownerUserId: u, approvalId: id },
    })
    .onConflictDoNothing();
  await tx.execute(
    sql`select pg_notify('openbot_work_offered', 'approval.resume')`,
  );
};

const actG = () =>
  and(
    isNull(gr.revokedAt),
    notExists(
      sql`(select 1 from ${mp} inner join ${ch} on ${ch.id} = ${mp.channelId} where ${mp.threadId} = ${gr.threadId} and ${ch.deletedAt} is not null)`,
    ),
  );
const rSnap = ({
  id,
  botId,
  toolRef,
  effect,
  scope,
  behaviour,
}: typeof tr.$inferSelect) => ({
  id,
  botId,
  toolRef,
  effect,
  scope,
  behaviour,
});
const trLive = (id: string) => and(eq(tr.id, id), isNull(tr.revokedAt));

export function createPolicyStore(db: Database): T.ApprovalPolicyStore {
  const audit = createAuditStore(db);
  const aud = (
    eventType: AuditEventType,
    targetType: string,
    targetId: string,
    actorUserId: string,
    payload: Record<string, unknown>,
    initiator?: AuditInitiator,
  ) =>
    recordAuditEvent(audit, {
      eventType,
      targetType,
      targetId,
      actorUserId,
      ...(initiator ? { initiator } : {}),
      payload,
    });
  const tRows = async () =>
    currentEdition() === "personal"
      ? []
      : db
          .select()
          .from(tr)
          .where(isNull(tr.revokedAt))
          .orderBy(desc(tr.createdAt));
  const preferences = async (u: string): Promise<T.ApprovalPreferences> => {
    const [r] = await db
      .select()
      .from(pr)
      .where(eq(pr.ownerUserId, u))
      .limit(1);
    return r
      ? {
          enabled: r.enabled,
          autoReview: r.autoReview,
          hostCommands: r.hostCommands,
        }
      : { ...DP };
  };
  const teamSettings = async (): Promise<T.ApprovalTeamSettings> => {
    if (currentEdition() === "personal") return { ...DT };
    const [r] = await db.select().from(ts).where(eq(ts.id, "team")).limit(1);
    return r
      ? {
          enforceAutoReview: r.enforceAutoReview,
          customRulesEnabled: r.customRulesEnabled,
          hostCommandsCap: r.hostCommandsCap,
          actionKinds: r.actionKinds ?? {},
        }
      : { ...DT };
  };
  const tMut = async <X>(
    by: string,
    change: string,
    extra: Record<string, unknown>,
    fn: () => Promise<[string, X]>,
  ) => {
    const before = (await tRows()).map(rSnap);
    const [id, out] = await fn();
    await aud("approval.rule_changed", "approval_rule", id, by, {
      change,
      layer: "team",
      ...extra,
      before,
      after: (await tRows()).map(rSnap),
    });
    return out;
  };
  return {
    preferences,
    async setPreferences(u, i) {
      const next = { ...(await preferences(u)), ...i };
      await db
        .insert(pr)
        .values({ ownerUserId: u, ...next })
        .onConflictDoUpdate({ target: pr.ownerUserId, set: next });
      await aud("approval.settings_changed", "approval_settings", u, u, {
        changed: i,
        settings: next,
        layer: "personal",
      });
      return next;
    },
    teamSettings,
    async setTeamSettings(by, i) {
      const cur = await teamSettings();
      const next = {
        ...cur,
        ...i,
        actionKinds: { ...cur.actionKinds, ...i.actionKinds },
      };
      await db
        .insert(ts)
        .values({ id: "team", ...next, updatedBy: by })
        .onConflictDoUpdate({
          target: ts.id,
          set: { ...next, updatedBy: by, updatedAt: now() },
        });
      await aud("approval.settings_changed", "approval_settings", "team", by, {
        changed: i,
        settings: next,
      });
      return next;
    },
    teamRules: tRows,
    async createRule(u, i) {
      const r = must(
        await db
          .insert(rl)
          .values({ id: crypto.randomUUID(), ownerUserId: u, ...i })
          .returning(),
      );
      await aud("approval.rule_changed", "approval_rule", r.id, u, {
        change: "created",
        layer: "personal",
        rule: i,
      });
      return r;
    },
    createTeamRule: (by, i) =>
      tMut(by, "created", { rule: i }, async () => {
        const r = must(
          await db
            .insert(tr)
            .values({ id: crypto.randomUUID(), createdBy: by, ...i })
            .returning(),
        );
        return [r.id, r];
      }),
    async updateRule(u, id, i) {
      const r = must(
        await db.update(rl).set(i).where(ownRule(u, id)).returning(),
      );
      await aud("approval.rule_changed", "approval_rule", id, u, {
        change: "updated",
        layer: "personal",
        changed: i,
      });
      return r;
    },
    updateTeamRule: (by, id, i) =>
      tMut(by, "updated", { changed: i }, async () => [
        id,
        must(await db.update(tr).set(i).where(trLive(id)).returning()),
      ]),
    revokeTeamRule: (by, id) =>
      tMut(by, "revoked", {}, async () => {
        must(
          await db
            .update(tr)
            .set({ revokedAt: now() })
            .where(trLive(id))
            .returning({ id: tr.id }),
        );
        return [id, undefined];
      }),
    findEquivalent: async ({
      ownerUserId,
      threadId,
      equivalence,
      excludeToolCallId,
    }) =>
      (
        await db
          .select()
          .from(rq)
          .where(
            and(
              eq(rq.ownerUserId, ownerUserId),
              sql`${rq.action}->>'threadId' = ${threadId}`,
              sql`${rq.action}->>'equivalence' = ${equivalence}`,
              sql`${rq.toolCallId} <> ${excludeToolCallId}`,
            ),
          )
          .orderBy(desc(rq.createdAt))
          .limit(1)
      )[0],
    async withdrawPending(u, reason, match, o = {}) {
      const pend = await db
        .select()
        .from(rq)
        .where(and(eq(rq.ownerUserId, u), eq(rq.status, "pending")));
      const out: string[] = [];
      for (const req of pend.filter((x) => match(x.action))) {
        const ok = await db.transaction(async (tx) => {
          const rows = await tx
            .update(rq)
            .set({
              status: "denied",
              result: { content: reason, error: reason },
              decidedAt: now(),
            })
            .where(and(ownReq(u, req.id), eq(rq.status, "pending")))
            .returning({ id: rq.id });
          if (!rows.length) return false;
          if (o.resume !== false) await enqueueResume(tx, u, req.id);
          return true;
        });
        if (!ok) continue;
        out.push(req.id);
        await aud("approval.withdrawn", "approval", req.id, u, {
          bot: req.action.botId,
          tool: req.action.toolRef,
          reason,
        });
      }
      return out;
    },
    conversationGrants: (u, t) =>
      db
        .select()
        .from(gr)
        .where(and(eq(gr.ownerUserId, u), eq(gr.threadId, t), actG())),
    allConversationGrants: (u) =>
      db
        .select()
        .from(gr)
        .where(and(eq(gr.ownerUserId, u), actG()))
        .orderBy(desc(gr.createdAt))
        .limit(100),
    async revokeConversationGrant(u, id) {
      const { botId, toolRef, effect, scope, kind, threadId } = must(
        await db
          .update(gr)
          .set({ revokedAt: now() })
          .where(
            and(eq(gr.ownerUserId, u), eq(gr.id, id), isNull(gr.revokedAt)),
          )
          .returning(),
      );
      await aud("approval.rule_changed", "approval_rule", id, u, {
        change: "revoked",
        layer: "conversation",
        rule: { botId, toolRef, effect, scope, ...(kind ? { kind } : {}) },
        threadId,
      });
    },
    recordDecision: ({
      ownerUserId,
      botId: bot,
      toolRef: tool,
      effect,
      scope,
      target,
      outcome,
      initiator,
      call,
    }) =>
      aud(
        "approval.evaluated",
        "approval",
        tool,
        ownerUserId,
        {
          decidedBy: "policy",
          bot,
          tool,
          effect,
          scope,
          ...targetSubject(target),
          outcome,
          ...(call ? { call } : {}),
        },
        initiator,
      ),
  };
}
