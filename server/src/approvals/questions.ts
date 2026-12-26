import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { questionPartSchema } from "../agents/escalation";
import { groupSourceForRun, submitGroupTurn } from "../channels/group";
import type { Database } from "../db/client";
import { workItems as wi } from "../db/schema/work";
import { ApprovalNotFoundError, ApprovalRefusedError } from "./types";

const id = z.string().min(1);
export const personQuestionSchema = z.object({
  actorId: id,
  botId: id,
  threadId: id,
  runId: id,
  question: z.string().min(1).max(6000),
  why: z.string().max(6000).optional(),
  parts: z.array(questionPartSchema).max(6).optional(),
  mode: z.literal("completed_question"),
  sourceBotId: id.optional(),
  channelId: id.optional(),
  initiator: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("person") }),
      z.object({ kind: z.literal("deployment") }),
      z.object({ kind: z.literal("routine"), id }),
      z.object({ kind: z.literal("responsibility"), id }),
      z.object({ kind: z.literal("memory"), id }),
      z.object({ kind: z.literal("handoff"), id }),
      z.object({
        kind: z.literal("background_agent"),
        id,
        sessionId: id.optional(),
      }),
    ])
    .optional(),
});
export type PersonQuestion = z.infer<typeof personQuestionSchema>;
export const questionConversationBot = (q: PersonQuestion) =>
  q.sourceBotId ?? q.botId;
export const questionContinuesInConversation = (q: PersonQuestion) =>
  q.initiator === undefined || q.initiator.kind === "person";
export const questionResponseMessage = (
  q: PersonQuestion,
  resp: string,
  msgId: string,
) => ({
  id: msgId,
  role: "user" as const,
  content: `In response to your question: ${q.question}\n\n${resp}`,
});
export function listedQuestion(row: {
  key: string;
  payload: unknown;
  createdAt: Date;
}) {
  const v = personQuestionSchema.safeParse(row.payload);
  return v.success
    ? {
        id: row.key,
        botId: v.data.botId,
        conversationBotId: questionConversationBot(v.data),
        threadId: v.data.threadId,
        channelId: v.data.channelId,
        question: v.data.question,
        why: v.data.why,
        parts: v.data.parts,
        createdAt: row.createdAt,
      }
    : null;
}
export type ApprovalQuestions = ReturnType<typeof createApprovalQuestions>;
export function createApprovalQuestions(
  db: Database,
  auth: (q: PersonQuestion) => Promise<void>,
) {
  const own = (u: string, k?: string) =>
    and(
      eq(wi.kind, "person.question"),
      sql`${wi.payload}->>'actorId' = ${u}`,
      ...(k ? [eq(wi.key, k)] : []),
    );
  return {
    async list(u: string) {
      return (
        await db
          .select()
          .from(wi)
          .where(and(own(u), isNull(wi.finishedAt)))
          .orderBy(desc(wi.createdAt))
          .limit(100)
      )
        .map(listedQuestion)
        .filter((r) => r !== null);
    },
    async respond(
      u: string,
      k: string,
      resp: string,
      { inConversation = false }: { inConversation?: boolean } = {},
    ): Promise<
      { id: string; queued: true } | { id: string; continueHere: true }
    > {
      const ans = z.string().trim().min(1).max(6000).parse(resp);
      const [cur] = await db.select().from(wi).where(own(u, k)).limit(1);
      if (!cur) throw new ApprovalNotFoundError();
      const p = personQuestionSchema.safeParse(cur.payload);
      if (!p.success)
        throw new ApprovalRefusedError(
          "This question has no completed conversation to continue.",
        );
      await auth(p.data);
      const grp = await groupSourceForRun(db, {
        threadId: p.data.threadId,
        actorId: u,
        botId: questionConversationBot(p.data),
      });
      return db.transaction(async (tx) => {
        const [r] = await tx
          .select()
          .from(wi)
          .where(own(u, k))
          .for("update")
          .limit(1);
        if (!r) throw new ApprovalNotFoundError();
        if (r.finishedAt)
          throw new ApprovalRefusedError("You already answered this question.");
        await tx
          .update(wi)
          .set({ finishedAt: sql`now()`, updatedAt: sql`now()` })
          .where(own(u, k));
        if (grp) {
          await submitGroupTurn(tx, {
            ownerUserId: u,
            channelId: grp.channelId,
            messageId: `person-response:${k}`,
            agentIds: [grp.botId],
            text: ans,
            inResponseTo: p.data.question,
          });
          return { id: k, queued: true as const };
        }
        if (inConversation && questionContinuesInConversation(p.data))
          return { id: k, continueHere: true as const };
        await tx
          .insert(wi)
          .values({
            kind: "person.response",
            key: k,
            payload: { ownerUserId: u, question: p.data, response: ans },
          })
          .onConflictDoNothing();
        await tx.execute(
          sql`select pg_notify('openbot_work_offered', 'person.response')`,
        );
        return { id: k, queued: true as const };
      });
    },
    async dismiss(u: string, k: string) {
      if (
        !(
          await db
            .update(wi)
            .set({ finishedAt: sql`now()`, updatedAt: sql`now()` })
            .where(and(own(u, k), isNull(wi.finishedAt)))
            .returning({ key: wi.key })
        ).length
      )
        throw new ApprovalNotFoundError();
      return { id: k, dismissed: true };
    },
  };
}
