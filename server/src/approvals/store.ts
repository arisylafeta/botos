import { and, desc, eq, isNull } from "drizzle-orm";
import { createAuditStore, recordAuditEvent } from "../audit";
import type { Database } from "../db/client";
import {
  approvalConversationGrants as gr,
  approvalPreferences as pr,
  approvalRules as rl,
  approvalRequests as rq,
} from "../db/schema/approvals";
import { intelligenceChannelMappings as mp } from "../db/schema/core";
import { botTasks as bt } from "../db/schema/tasks";
import {
  createPolicyStore,
  enqueueResume,
  must,
  now,
  ownReq,
  ownRule,
} from "./policy-store";
import type * as T from "./types";
import {
  ApprovalRefusedError,
  offersStandingRule,
  targetSubject,
} from "./types";

export function createApprovalStore(db: Database): T.ApprovalStore {
  const audit = createAuditStore(db);
  const rScope = (a: T.ApprovalAction) =>
    and(
      eq(rl.ownerUserId, a.actorId),
      eq(rl.botId, a.botId),
      eq(rl.toolRef, a.toolRef),
      eq(rl.effect, a.effect),
      eq(rl.scope, a.scope),
      a.account ? eq(rl.account, a.account) : isNull(rl.account),
      eq(rl.behaviour, "allow"),
      isNull(rl.revokedAt),
    );
  const get = async (u: string, id: string) =>
    must(await db.select().from(rq).where(ownReq(u, id)).limit(1));
  return {
    enabled: async (u) =>
      (await db.select().from(pr).where(eq(pr.ownerUserId, u)).limit(1))[0]
        ?.enabled === true,
    setEnabled: async (u, enabled) => {
      await db
        .insert(pr)
        .values({ ownerUserId: u, enabled })
        .onConflictDoUpdate({ target: pr.ownerUserId, set: { enabled } });
    },
    get,
    list: (u) =>
      db
        .select()
        .from(rq)
        .where(eq(rq.ownerUserId, u))
        .orderBy(desc(rq.createdAt))
        .limit(100),
    open: (a) =>
      db.transaction(async (tx) => {
        const [rule] = a.policy
          ? []
          : await tx.select().from(rl).where(rScope(a)).limit(1);
        const { actorId: ownerUserId, runId, toolCallId, actionDigest } = a;
        await tx
          .insert(rq)
          .values({
            id: crypto.randomUUID(),
            ownerUserId,
            runId,
            toolCallId,
            actionDigest,
            action: a,
            status: rule ? "approved" : "pending",
            decision: rule ? "allow_always" : null,
            decidedAt: rule ? now() : null,
          })
          .onConflictDoNothing();
        const r = must(
          await tx
            .select()
            .from(rq)
            .where(
              and(
                eq(rq.ownerUserId, ownerUserId),
                eq(rq.runId, runId),
                eq(rq.toolCallId, toolCallId),
              ),
            )
            .limit(1),
        );
        if (r.actionDigest !== actionDigest)
          throw new ApprovalRefusedError("The approved action has changed.");
        return r;
      }),
    async decide(u, id, d) {
      const { upd, req } = await db.transaction(async (tx) => {
        const req = must(
          await tx
            .select()
            .from(rq)
            .where(ownReq(u, id))
            .for("update")
            .limit(1),
        );
        if (req.status !== "pending")
          throw new ApprovalRefusedError("This request was already decided.");
        const ho = req.action.policy?.behaviour === "hand_off";
        if (ho && d !== "handled" && d !== "deny")
          throw new ApprovalRefusedError(
            "This action is handed to you. Do it yourself and mark it done, or decline it.",
          );
        if (!ho && d === "handled")
          throw new ApprovalRefusedError(
            "Only an action handed to you can be marked done by you.",
          );
        if (
          (d === "allow_always" || d === "allow_conversation") &&
          !offersStandingRule(req.action)
        )
          throw new ApprovalRefusedError(
            req.action.policy?.closed
              ? "Your admin set this to ask every time. Allow it once, or deny it."
              : "Tasks started from a check-in ask before every change. Allow this once, or deny it.",
          );
        const {
          botId,
          toolRef,
          effect,
          scope,
          account,
          policy: p,
          threadId,
        } = req.action;
        const base = {
          id: crypto.randomUUID(),
          ownerUserId: u,
          botId,
          toolRef,
          effect,
          scope,
          account: account ?? null,
          kind: p?.kind ?? null,
        };
        if (d === "allow_always") await tx.insert(rl).values(base);
        if (d === "allow_conversation")
          await tx.insert(gr).values({ ...base, threadId, approvalId: id });
        const upd = must(
          await tx
            .update(rq)
            .set({
              decision: d,
              status: d === "deny" ? "denied" : "approved",
              decidedAt: now(),
            })
            .where(ownReq(u, id))
            .returning(),
        );
        await enqueueResume(tx, u, id);
        return { upd, req };
      });
      const { botId: bot, toolRef: tool, scope, target, declined } = req.action;
      await recordAuditEvent(audit, {
        eventType: "approval.person_decided",
        targetType: "approval",
        targetId: id,
        actorUserId: u,
        payload: {
          decidedBy: "person",
          decision: d,
          bot,
          tool,
          scope,
          ...targetSubject(target),
        },
      });
      if (d === "deny" && declined) await recordAuditEvent(audit, declined);
      return upd;
    },
    consume: (u, id, digest) =>
      db.transaction(async (tx) => {
        const req = must(
          await tx
            .select()
            .from(rq)
            .where(ownReq(u, id))
            .for("update")
            .limit(1),
        );
        if (req.actionDigest !== digest)
          throw new ApprovalRefusedError("The approved action has changed.");
        if (req.status !== "approved") return false;
        if (
          req.decision === "allow_always" &&
          !(
            await tx
              .select()
              .from(rl)
              .where(rScope(req.action))
              .for("share")
              .limit(1)
          ).length
        )
          return false;
        if (
          req.decision === "allow_conversation" &&
          !(
            await tx
              .select({ id: gr.id })
              .from(gr)
              .where(and(eq(gr.approvalId, id), isNull(gr.revokedAt)))
              .limit(1)
          ).length
        )
          return false;
        return (
          (
            await tx
              .update(rq)
              .set({ status: "consumed", consumedAt: now() })
              .where(and(ownReq(u, id), eq(rq.status, "approved")))
              .returning({ id: rq.id })
          ).length === 1
        );
      }),
    async saveResult(u, id, result) {
      const rows = await db
        .update(rq)
        .set({ result })
        .where(and(ownReq(u, id), isNull(rq.result)))
        .returning({ id: rq.id });
      if (!rows.length) await get(u, id);
      return rows.length > 0;
    },
    finish: async (u, id) => {
      must(
        await db
          .update(rq)
          .set({ status: "completed", completedAt: now() })
          .where(ownReq(u, id))
          .returning({ id: rq.id }),
      );
    },
    rules: (u) =>
      db
        .select()
        .from(rl)
        .where(and(eq(rl.ownerUserId, u), isNull(rl.revokedAt)))
        .orderBy(desc(rl.createdAt)),
    policy: createPolicyStore(db),
    asksEveryChange: async (u, t) =>
      (
        await db
          .select({ id: bt.id })
          .from(bt)
          .innerJoin(mp, and(eq(mp.channelId, bt.channelId), eq(mp.userId, u)))
          .where(
            and(
              eq(bt.ownerUserId, u),
              eq(bt.origin, "check_in"),
              eq(mp.threadId, t),
            ),
          )
          .limit(1)
      ).length > 0,
    revoke: async (u, id) => {
      must(
        await db
          .update(rl)
          .set({ revokedAt: now() })
          .where(ownRule(u, id))
          .returning({ id: rl.id }),
      );
    },
  };
}
