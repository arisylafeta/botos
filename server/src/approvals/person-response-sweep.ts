import type { TurnRunner } from "@openbot/toolkit/turn-types";
import { z } from "zod";
import type { RunAssertion } from "../agents/callback-token";
import type { AgentActor } from "../agents/profile-types";
import { PERSON_INITIATOR } from "../audit";
import type { ChannelStore } from "../channels/routes";
import type { DeliveryScope } from "../delivery/types";
import type {
  Responsibility,
  ResponsibilityStore,
} from "../responsibilities/types";
import type { WorkQueue } from "../work/queue";
import { PERSON_QUESTION_WAITING } from "./question-resume";
import {
  type PersonQuestion,
  personQuestionSchema,
  questionConversationBot,
  questionResponseMessage,
} from "./questions";
import { ApprovalRefusedError } from "./types";

const pay = z.object({
  ownerUserId: z.string().min(1),
  question: personQuestionSchema,
  response: z.string().min(1).max(6000),
});
export function createPersonResponseTick(d: {
  approvalQueue: WorkQueue;
  personResponseOwner: string;
  authoriseQuestion: (q: PersonQuestion) => Promise<unknown>;
  approvalContinuationRunner: TurnRunner;
  responsibilityStore: ResponsibilityStore;
  responsibilityAnswerTurn: (g: {
    responsibility: Responsibility;
    responsibilityRunId: string | undefined;
  }) => TurnRunner;
  sourceForCoordinationRun: (
    r: RunAssertion,
  ) => Promise<{ channelId: string } | null | undefined>;
  channelStore: ChannelStore;
  actorFor: (u: string) => Promise<AgentActor>;
  notify: (
    s: DeliveryScope,
    i: { id: string; text: string; kind: "reply" },
  ) => Promise<void>;
}): () => Promise<void> {
  return async () => {
    try {
      const [item] = await d.approvalQueue.claim({
        kind: "person.response",
        owner: d.personResponseOwner,
        leaseMs: 600_000,
        limit: 1,
        maxAttempts: 1,
      });
      if (!item) return;
      try {
        const p = pay.parse(item.payload);
        if (p.ownerUserId !== p.question.actorId)
          throw new ApprovalRefusedError(
            "The saved question owner does not match.",
          );
        await d.authoriseQuestion(p.question);
        const msgId = `person-response:${item.key}`;
        const botId = questionConversationBot(p.question);
        const userMessage = questionResponseMessage(
          p.question,
          p.response,
          msgId,
        );
        const init = p.question.initiator ?? PERSON_INITIATOR;
        let out: { replyText: string };
        if (init.kind === "responsibility") {
          const resp = await d.responsibilityStore.get(p.ownerUserId, init.id);
          if (resp.threadId !== p.question.threadId || resp.agentId !== botId)
            throw new ApprovalRefusedError(
              "That answer does not belong to this goal's conversation.",
            );
          const [lat] = await d.responsibilityStore.listRuns(
            p.ownerUserId,
            resp.id,
          );
          if (
            lat?.status === "waiting" &&
            lat.waiting?.kind === PERSON_QUESTION_WAITING
          ) {
            await d.responsibilityStore.resumeWaiting(p.ownerUserId, lat.id, {
              content: `The person answered: ${p.response}`,
            });
            out = { replyText: "" };
          } else {
            out = await d.responsibilityAnswerTurn({
              responsibility: resp,
              responsibilityRunId: lat?.id,
            })({
              ownerUserId: p.ownerUserId,
              routineId: resp.id,
              agentId: botId,
              threadId: p.question.threadId,
              initiator: init,
              instruction: "",
              userMessage,
            });
          }
        } else {
          out = await d.approvalContinuationRunner({
            ownerUserId: p.ownerUserId,
            routineId: "person-response",
            agentId: botId,
            threadId: p.question.threadId,
            initiator: init,
            instruction: "",
            userMessage,
          });
        }
        const src = await d.sourceForCoordinationRun({
          ...p.question,
          botId,
          depth: 0,
        });
        if (src && out.replyText) {
          await d.channelStore.recordActivity(
            await d.actorFor(p.ownerUserId),
            src.channelId,
            { text: out.replyText, agentId: botId, at: new Date() },
            { id: msgId },
          );
          await d.notify(
            {
              ownerUserId: p.ownerUserId,
              channelId: src.channelId,
              agentId: botId,
              threadId: p.question.threadId,
            },
            { id: msgId, text: out.replyText, kind: "reply" },
          );
        }
        if (
          !(await d.approvalQueue.finish({
            kind: item.kind,
            key: item.key,
            owner: d.personResponseOwner,
          }))
        )
          throw new Error(
            "The question response lease was lost before completion.",
          );
      } catch (e) {
        await d.approvalQueue.release({
          kind: item.kind,
          key: item.key,
          owner: d.personResponseOwner,
          delayMs: 0,
          reason: e instanceof Error ? e.message : String(e),
        });
        throw e;
      }
    } catch (e) {
      console.error(
        JSON.stringify({
          type: "person-response-error",
          error: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  };
}
