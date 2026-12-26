import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/turn-types";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { headlessTurnRefusal } from "../admin/controls";
import type { AgentActor } from "../agents/profile-types";
import { PERSON_INITIATOR } from "../audit";
import type { GroupConversations } from "../channels/group";
import type { ChannelStore } from "../channels/routes";
import type { Database } from "../db/client";
import {
  intelligenceChannelMappings as mp,
  routineRuns as rn,
  responsibilityRuns as rr,
} from "../db/schema";
import type { DeliveryScope } from "../delivery/types";
import type { ResponsibilityStore } from "../responsibilities/types";
import { DEFAULT_MAX_ATTEMPTS, type WorkQueue } from "../work/queue";
import type { ApprovalResumeDependencies, ApprovalService } from "./service";

const pay = z.object({
  ownerUserId: z.string().min(1),
  approvalId: z.string().min(1),
});
export function createApprovalResumeTick(d: {
  approvalQueue: WorkQueue;
  approvalOwner: string;
  approvalService: ApprovalService;
  executeApprovedAction: ApprovalResumeDependencies["execute"];
  database: Database;
  responsibilityStore: ResponsibilityStore;
  groupConversations: Pick<GroupConversations, "continueWaiting">;
  approvalContinuationRunner: TurnRunner;
  channelStore: ChannelStore;
  actorFor: (u: string) => Promise<AgentActor>;
  notify: (
    s: DeliveryScope,
    i: { id: string; text: string; kind: "reply" },
  ) => Promise<void>;
  transcriptHolds?: (i: {
    ownerUserId: string;
    threadId: string;
    replyText: string;
  }) => Promise<void>;
}): () => Promise<void> {
  return async () => {
    try {
      const [item] = await d.approvalQueue.claim({
        kind: "approval.resume",
        owner: d.approvalOwner,
        leaseMs: 900_000,
        limit: 1,
      });
      if (!item) return;
      let abandon: ((r: string) => Promise<void>) | undefined;
      try {
        const { ownerUserId: u, approvalId: aid } = pay.parse(item.payload);
        const deps: ApprovalResumeDependencies = {
          refusal: (a) =>
            headlessTurnRefusal({
              ownerUserId: a.actorId,
              agentId: a.botId,
              threadId: a.threadId,
            }),
          validate: (a) =>
            d.approvalService.validateReentry(a, () =>
              d.executeApprovedAction(a),
            ),
          execute: d.executeApprovedAction,
          continue: async ({
            continuation: s,
            result,
            messageId,
            approvalId,
          }) => {
            const [w] = await d.database
              .select({ id: rr.id })
              .from(rr)
              .where(
                and(
                  eq(rr.status, "waiting"),
                  sql`${rr.waiting}->>'approvalId' = ${approvalId}`,
                ),
              )
              .limit(1);
            if (w) {
              await d.responsibilityStore.resumeWaiting(u, w.id, result);
              return;
            }
            const req = await d.approvalService.store.get(u, approvalId);
            let waitOn: { message: string; approvalId?: string } | undefined;
            let out = { replyText: "" };
            try {
              out = await d.groupConversations.continueWaiting(approvalId, () =>
                d.approvalContinuationRunner({
                  ownerUserId: u,
                  routineId: "approval",
                  agentId: req.action.botId,
                  threadId: s.threadId,
                  instruction: "",
                  initiator: s.initiator ?? PERSON_INITIATOR,
                  continuation: { snapshot: s, result, messageId },
                }),
              );
            } catch (e) {
              if (!(e instanceof HeadlessToolSuspension)) throw e;
              waitOn = {
                message: e.message,
                ...(typeof e.waiting.approvalId === "string"
                  ? { approvalId: e.waiting.approvalId }
                  : {}),
              };
            }
            if (out.replyText)
              await d.transcriptHolds?.({
                ownerUserId: u,
                threadId: s.threadId,
                replyText: out.replyText,
              });
            const [src] = await d.database
              .select({ channelId: mp.channelId })
              .from(mp)
              .where(and(eq(mp.userId, u), eq(mp.threadId, s.threadId)))
              .limit(1);
            if (src && (out.replyText || waitOn)) {
              const actor = await d.actorFor(u);
              if (out.replyText) {
                await d.channelStore.recordActivity(
                  actor,
                  src.channelId,
                  {
                    text: out.replyText,
                    agentId: req.action.botId,
                    at: new Date(),
                  },
                  { id: messageId },
                );
                await d.notify(
                  {
                    ownerUserId: u,
                    channelId: src.channelId,
                    agentId: req.action.botId,
                    threadId: s.threadId,
                  },
                  { id: messageId, text: out.replyText, kind: "reply" },
                );
              }
              if (waitOn)
                await d.channelStore.recordActivity(
                  actor,
                  src.channelId,
                  {
                    text: waitOn.message,
                    agentId: req.action.botId,
                    at: new Date(),
                  },
                  { id: `${messageId}:waiting` },
                );
            }
            const wr = and(
              eq(rn.status, "waiting"),
              sql`${rn.waiting}->>'approvalId' = ${approvalId}`,
            );
            if (waitOn) {
              if (waitOn.approvalId)
                await d.database
                  .update(rn)
                  .set({
                    waiting: sql`jsonb_set(${rn.waiting}, '{approvalId}', to_jsonb(${waitOn.approvalId}::text))`,
                  })
                  .where(wr);
              return;
            }
            await d.database
              .update(rn)
              .set({
                status: "succeeded",
                finishedAt: new Date(),
                error: null,
                waiting: null,
              })
              .where(wr);
          },
        };
        abandon = (r) => d.approvalService.abandon(u, aid, r, deps);
        await d.approvalService.resume(u, aid, deps);
        if (
          !(await d.approvalQueue.finish({
            kind: item.kind,
            key: item.key,
            owner: d.approvalOwner,
          }))
        )
          throw new Error(
            "The approval work lease was lost before completion.",
          );
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        if (abandon && item.attempts >= DEFAULT_MAX_ATTEMPTS) {
          try {
            await abandon(reason);
            await d.approvalQueue.finish({
              kind: item.kind,
              key: item.key,
              owner: d.approvalOwner,
            });
            return;
          } catch {}
        }
        await d.approvalQueue.release({
          kind: item.kind,
          key: item.key,
          owner: d.approvalOwner,
          delayMs: 10_000,
          reason,
        });
        throw e;
      }
    } catch (e) {
      console.error(
        JSON.stringify({
          type: "approval-resume-error",
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  };
}
