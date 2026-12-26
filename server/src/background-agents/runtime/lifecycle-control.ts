import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { PERSON_INITIATOR, recordAuditEvent } from "../../audit";
import {
  type BackgroundAgentMessageRow,
  backgroundAgentMessages,
  backgroundAgentRuns,
  backgroundAgentSessions,
} from "../../db/schema";
import type { BgAgentActor } from "../actor-types";
import type { BudgetAndLimitsOps } from "./budget-and-limits";
import type { SessionQueries } from "./session-queries";
import {
  BG_REPLY_NOTIFY_CHANNEL,
  type BgRunDto,
  type BgSessionSummaryDto,
  MAX_MESSAGE_CONTENT_CHARS,
  type RuntimeCore,
  type StartRunInput,
} from "./types";

export function createSessionControlOps(
  core: RuntimeCore,
  queries: SessionQueries,
  budget: BudgetAndLimitsOps,
  startRun: (input: StartRunInput) => Promise<{
    run: BgRunDto;
    session: BgSessionSummaryDto;
    ephemeralToken: string;
    runAssertion: string;
    deduplicated: boolean;
  }>,
) {
  const { database, auditStore, now } = core;

  async function tryInlineReplyCas(input: {
    sessionId: string;
    questionId: string;
    direction: "bot_to_agent" | "human_to_agent";
    contentText: string;
    actorUserId: string;
    fromHuman: boolean;
  }): Promise<{ delivered: true; replyId: string } | { delivered: false }> {
    return database.transaction(async (tx) => {
      const [claimed] = await tx
        .update(backgroundAgentMessages)
        .set({ inlineWaitExpiresAt: null })
        .where(
          and(
            eq(backgroundAgentMessages.id, input.questionId),
            eq(backgroundAgentMessages.sessionId, input.sessionId),
            sql`${backgroundAgentMessages.inlineWaitExpiresAt} > now()`,
          ),
        )
        .returning({
          id: backgroundAgentMessages.id,
          runId: backgroundAgentMessages.runId,
        });

      if (!claimed) return { delivered: false };

      const replyId = `bgm_${randomUUID()}`;
      await tx.insert(backgroundAgentMessages).values({
        id: replyId,
        sessionId: input.sessionId,
        runId: claimed.runId,
        direction: input.direction,
        kind: "reply",
        inReplyToId: claimed.id,
        contentText: input.contentText.slice(0, MAX_MESSAGE_CONTENT_CHARS),
        payload: { inline: true },
      });

      await tx
        .update(backgroundAgentSessions)
        .set({
          pendingQuestionId: null,
          status: "running",
          ...(input.fromHuman ? { wakeupCount: 0 } : {}),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, input.sessionId));

      if (claimed.runId) {
        await tx
          .update(backgroundAgentRuns)
          .set({ status: "running", updatedAt: now() })
          .where(
            and(
              eq(backgroundAgentRuns.id, claimed.runId),
              eq(backgroundAgentRuns.status, "waiting_input"),
            ),
          );
      }

      const notifyPayload = JSON.stringify({
        sessionId: input.sessionId,
        questionId: claimed.id,
        replyId,
      });
      await tx.execute(
        sql`select pg_notify(${BG_REPLY_NOTIFY_CHANNEL}, ${notifyPayload})`,
      );

      return { delivered: true, replyId };
    });
  }

  async function steerSession(input: {
    actor: BgAgentActor;
    sessionId: string;
    instruction: string;
    mode?: "auto" | "steer" | "follow_up";
    fromHuman?: boolean;
    clearPendingQuestion?: boolean;
  }): Promise<{
    sessionId: string;
    runId: string;
    messageId: string;
    startedNewRun: boolean;
  }> {
    const { session, agent } = await queries.requireSessionForActor(
      input.actor,
      input.sessionId,
    );

    const activeRun = await queries.findLatestActiveRun(session.id);

    const shouldClearQuestion = Boolean(
      input.clearPendingQuestion ||
        session.status === "waiting_bot" ||
        session.pendingQuestionId,
    );
    if (input.fromHuman || shouldClearQuestion) {
      await database
        .update(backgroundAgentSessions)
        .set({
          ...(input.fromHuman ? { wakeupCount: 0 } : {}),
          ...(shouldClearQuestion
            ? {
                pendingQuestionId: null,
                ...(session.status === "waiting_bot"
                  ? { status: activeRun ? "running" : "active" }
                  : {}),
              }
            : {}),
          updatedAt: now(),
        })
        .where(eq(backgroundAgentSessions.id, session.id));
    }

    const mode = input.mode ?? "auto";
    if (!activeRun || mode === "follow_up") {
      const started = await startRun({
        actor: input.actor,
        sessionId: session.id,
        prompt: input.instruction,
        idempotencySalt: `steer-${randomUUID()}`,
      });
      return {
        sessionId: session.id,
        runId: started.run.id,
        messageId: started.run.id,
        startedNewRun: true,
      };
    }

    const { message } = await budget.appendMessage({
      sessionId: session.id,
      runId: activeRun.id,
      direction: input.fromHuman ? "human_to_agent" : "bot_to_agent",
      kind: "steer",
      contentText: input.instruction,
      payload: { mode, consumedByHook: false },
      ownerUserId: session.ownerUserId,
    });
    const messageId = message?.id ?? `bgm_${randomUUID()}`;

    await budget.enqueueControl(session.id, messageId, {
      op: "steer",
      sessionId: session.id,
      runId: activeRun.id,
      instruction: input.instruction,
      mode,
    });

    await recordAuditEvent(auditStore, {
      eventType: "bg_agent.steered",
      targetType: "background_agent_session",
      targetId: session.id,
      actorUserId: input.actor.id,
      initiator: input.fromHuman ? PERSON_INITIATOR : session.originInitiator,
      payload: {
        backgroundAgentId: agent.id,
        runId: activeRun.id,
        mode,
        fromHuman: Boolean(input.fromHuman),
      },
    });

    return {
      sessionId: session.id,
      runId: activeRun.id,
      messageId,
      startedNewRun: false,
    };
  }

  async function replyToSession(input: {
    actor: BgAgentActor;
    sessionId: string;
    message: string;
    inReplyTo?: string;
    mode?: "auto" | "steer" | "follow_up";
    fromHuman?: boolean;
  }): Promise<
    | { delivered: "inline"; sessionId: string; replyId: string }
    | {
        delivered: "input_reply";
        sessionId: string;
        runId: string;
        messageId: string;
      }
    | {
        delivered: "steer" | "new_run";
        sessionId: string;
        runId: string;
        messageId: string;
      }
  > {
    const { session, agent } = await queries.requireSessionForActor(
      input.actor,
      input.sessionId,
    );

    const fromHuman = Boolean(input.fromHuman);
    const questionId =
      input.inReplyTo ?? session.pendingQuestionId ?? undefined;

    if (questionId) {
      const cas = await tryInlineReplyCas({
        sessionId: session.id,
        questionId,
        direction: fromHuman ? "human_to_agent" : "bot_to_agent",
        contentText: input.message,
        actorUserId: input.actor.id,
        fromHuman,
      });

      if (cas.delivered) {
        await recordAuditEvent(auditStore, {
          eventType: "bg_agent.replied",
          targetType: "background_agent_session",
          targetId: session.id,
          actorUserId: input.actor.id,
          initiator: fromHuman ? PERSON_INITIATOR : session.originInitiator,
          payload: {
            backgroundAgentId: agent.id,
            questionId,
            replyId: cas.replyId,
            inline: true,
          },
        });
        return {
          delivered: "inline",
          sessionId: session.id,
          replyId: cas.replyId,
        };
      }
    }

    if (fromHuman) {
      await database
        .update(backgroundAgentSessions)
        .set({ wakeupCount: 0, updatedAt: now() })
        .where(eq(backgroundAgentSessions.id, session.id));
    }

    const [waitingRun] = await database
      .select()
      .from(backgroundAgentRuns)
      .where(
        and(
          eq(backgroundAgentRuns.sessionId, session.id),
          eq(backgroundAgentRuns.status, "waiting_input"),
        ),
      )
      .orderBy(desc(backgroundAgentRuns.runNumber))
      .limit(1);

    if (waitingRun && questionId) {
      const { message } = await budget.appendMessage({
        sessionId: session.id,
        runId: waitingRun.id,
        direction: fromHuman ? "human_to_agent" : "bot_to_agent",
        kind: "reply",
        inReplyToId: questionId,
        contentText: input.message,
        ownerUserId: session.ownerUserId,
      });
      const messageId = message?.id ?? `bgm_${randomUUID()}`;

      const [questionRow] = await database
        .select({ payload: backgroundAgentMessages.payload })
        .from(backgroundAgentMessages)
        .where(eq(backgroundAgentMessages.id, questionId))
        .limit(1);
      const rawRequestId = (
        questionRow?.payload as { requestId?: unknown } | undefined
      )?.requestId;
      const requestId =
        typeof rawRequestId === "string" && rawRequestId
          ? rawRequestId
          : questionId;

      await database
        .update(backgroundAgentSessions)
        .set({ pendingQuestionId: null, status: "running", updatedAt: now() })
        .where(eq(backgroundAgentSessions.id, session.id));
      await database
        .update(backgroundAgentRuns)
        .set({ status: "running", updatedAt: now() })
        .where(eq(backgroundAgentRuns.id, waitingRun.id));

      await budget.enqueueControl(session.id, messageId, {
        op: "input_reply",
        sessionId: session.id,
        runId: waitingRun.id,
        requestId,
        answer: input.message,
      });

      await recordAuditEvent(auditStore, {
        eventType: "bg_agent.replied",
        targetType: "background_agent_session",
        targetId: session.id,
        actorUserId: input.actor.id,
        initiator: fromHuman ? PERSON_INITIATOR : session.originInitiator,
        payload: {
          backgroundAgentId: agent.id,
          runId: waitingRun.id,
          questionId,
          requestId,
          inline: false,
        },
      });

      return {
        delivered: "input_reply",
        sessionId: session.id,
        runId: waitingRun.id,
        messageId,
      };
    }

    const steered = await steerSession({
      actor: input.actor,
      sessionId: session.id,
      instruction: input.message,
      mode: input.mode ?? "auto",
      fromHuman,
      clearPendingQuestion: Boolean(questionId || session.pendingQuestionId),
    });
    return {
      delivered: steered.startedNewRun ? "new_run" : "steer",
      sessionId: steered.sessionId,
      runId: steered.runId,
      messageId: steered.messageId,
    };
  }

  async function respondInput(input: {
    actor: BgAgentActor;
    sessionId: string;
    requestId: string;
    answer: string;
    fromHuman?: boolean;
  }) {
    return replyToSession({
      actor: input.actor,
      sessionId: input.sessionId,
      message: input.answer,
      inReplyTo: input.requestId,
      fromHuman: input.fromHuman ?? true,
    });
  }

  async function findStalePendingSteers(
    sessionId: string,
  ): Promise<BackgroundAgentMessageRow | null> {
    const [row] = await database
      .select()
      .from(backgroundAgentMessages)
      .where(
        and(
          eq(backgroundAgentMessages.sessionId, sessionId),
          inArray(backgroundAgentMessages.direction, [
            "bot_to_agent",
            "human_to_agent",
          ]),
          eq(backgroundAgentMessages.kind, "steer"),
          sql`coalesce((${backgroundAgentMessages.payload}->>'consumedByHook')::boolean, false) = false`,
        ),
      )
      .orderBy(asc(backgroundAgentMessages.seq))
      .limit(1);
    return row ?? null;
  }

  async function markSteerConsumedByHook(messageId: string): Promise<void> {
    await database
      .update(backgroundAgentMessages)
      .set({
        payload: sql`${backgroundAgentMessages.payload} || '{"consumedByHook":true}'::jsonb`,
      })
      .where(eq(backgroundAgentMessages.id, messageId));
  }

  return {
    steerSession,
    replyToSession,
    respondInput,
    findStalePendingSteers,
    markSteerConsumedByHook,
  };
}
