import { eq } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import {
  backgroundAgentMessages,
  backgroundAgentSessions,
} from "../../db/schema";
import type { VerifiedSessionAuth } from "../callbacks/types";
import type { BackgroundAgentRuntime } from "../runtime";
import type { InlineWaitController } from "./inline-wait";
import {
  type JsonRpcId,
  jsonRpcError,
  type McpHttpResponse,
  mcpErrorReply,
  mcpOkReply,
} from "./jsonrpc";
import {
  AskBotSchema,
  DeliverResultSchema,
  ReportProgressSchema,
  RequestHumanDecisionSchema,
} from "./schemas";

type ValidSessionAuth = Extract<VerifiedSessionAuth, { ok: true }>;

export type SessionMcpContext = {
  runtime: BackgroundAgentRuntime;
  inlineWaitMs: number;
  inlineWait: InlineWaitController;
};

export async function handleSessionMcpCall(
  ctx: SessionMcpContext,
  input: {
    auth: ValidSessionAuth;
    id: JsonRpcId;
    name: string;
    args: unknown;
    signal?: AbortSignal;
  },
): Promise<McpHttpResponse> {
  const { runtime, inlineWaitMs, inlineWait } = ctx;
  const { auth, id, name, args, signal } = input;

  await recordAuditEvent(runtime.auditStore, {
    eventType: "bg_agent.callback_received",
    targetType: "background_agent_session",
    targetId: auth.session.id,
    actorUserId: auth.session.ownerUserId,
    initiator: auth.assertion.initiator,
    payload: { channel: "mcp", tool: name, runId: auth.run.id },
  }).catch(() => {});

  const eventId = (prefix: string) =>
    id !== undefined && id !== null
      ? `${prefix}:${auth.run.id}:${String(id)}`
      : null;
  const invalidArgs = (
    issues: readonly { message?: string }[],
    fallback: string,
  ) => mcpErrorReply(id, { error: issues[0]?.message ?? fallback });

  switch (name) {
    case "report_progress": {
      const parsed = ReportProgressSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgs(parsed.error.issues, "Invalid progress args.");
      }
      const { summary, step, total_steps, percent } = parsed.data;
      await runtime.appendMessage({
        sessionId: auth.session.id,
        runId: auth.run.id,
        direction: "system",
        kind: "progress",
        externalEventId: eventId("mcp-progress"),
        contentText: summary,
        payload: {
          ...(step !== undefined ? { step } : {}),
          ...(total_steps !== undefined ? { totalSteps: total_steps } : {}),
          ...(percent !== undefined ? { percent } : {}),
        },
        ownerUserId: auth.session.ownerUserId,
      });
      runtime.streamBus.publishProgressDebounced(auth.session.ownerUserId, {
        type: "progress",
        sessionId: auth.session.id,
        runId: auth.run.id,
        summary: summary.slice(0, 400),
        ...(step !== undefined ? { step } : {}),
        ...(total_steps !== undefined ? { totalSteps: total_steps } : {}),
        ...(percent !== undefined ? { percent } : {}),
        ts: runtime.now().toISOString(),
      });
      return mcpOkReply(id, { ok: true, delivered: "progress" });
    }

    case "ask_bot": {
      const parsed = AskBotSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgs(parsed.error.issues, "Invalid ask_bot args.");
      }
      const { question, context, options, blocking } = parsed.data;
      const fullText = context
        ? `${question}\n\nContext:\n${context}`
        : question;

      const { message, inserted } = await runtime.appendMessage({
        sessionId: auth.session.id,
        runId: auth.run.id,
        direction: "agent_to_bot",
        kind: "question",
        externalEventId: eventId("mcp-ask"),
        inlineWaitSeconds: blocking ? inlineWaitMs / 1_000 : null,
        contentText: fullText,
        payload: {
          question,
          ...(context ? { context } : {}),
          ...(options ? { options } : {}),
          blocking,
        },
        ownerUserId: auth.session.ownerUserId,
      });

      if (!inserted || !message) {
        return mcpOkReply(id, { ok: true, deduplicated: true });
      }

      await runtime.database
        .update(backgroundAgentSessions)
        .set({
          status: "waiting_bot",
          pendingQuestionId: message.id,
          updatedAt: runtime.now(),
        })
        .where(eq(backgroundAgentSessions.id, auth.session.id));

      const wake = await runtime.scheduleBotWakeupOrTripBreaker({
        session: {
          ...auth.session,
          status: "waiting_bot",
          pendingQuestionId: message.id,
        },
        agent: auth.agent,
        reason: `mcp.ask_bot:${message.id}`,
      });

      if (wake.breakerTripped) {
        if (blocking) {
          await runtime.database
            .update(backgroundAgentMessages)
            .set({ inlineWaitExpiresAt: null })
            .where(eq(backgroundAgentMessages.id, message.id));
        }
        return mcpOkReply(id, {
          ok: false,
          answered: false,
          loop_breaker_tripped: true,
          message:
            "Automatic Bot wakeup limit reached; escalated to human on Action Board.",
        });
      }

      if (!blocking) {
        return mcpOkReply(id, {
          ok: true,
          queued: true,
          question_id: message.id,
        });
      }

      const waited = await inlineWait.waitForInlineReply({
        sessionId: auth.session.id,
        questionId: message.id,
        timeoutMs: inlineWaitMs,
        signal,
      });

      if (waited.answered) {
        return mcpOkReply(id, {
          ok: true,
          answered: true,
          inline: true,
          question_id: message.id,
          reply_id: waited.replyId,
          answer: waited.answer,
        });
      }

      return mcpOkReply(id, {
        ok: true,
        answered: false,
        timed_out: true,
        question_id: message.id,
        message:
          "Bot did not answer within the inline wait window; any later reply will arrive as a follow-up.",
      });
    }

    case "deliver_result": {
      const parsed = DeliverResultSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgs(parsed.error.issues, "Invalid deliver_result args.");
      }
      const data = parsed.data;
      const summaryLines = [data.headline, "", data.summary];
      if (data.deliverables && data.deliverables.length > 0) {
        summaryLines.push(
          "",
          "Deliverables:",
          ...data.deliverables.map((item) => `- ${item}`),
        );
      }
      if (data.verification) {
        summaryLines.push(
          "",
          `Self-reported verification: ${data.verification}`,
        );
      }

      const result = await runtime.recordEvent({
        sessionId: auth.session.id,
        runId: auth.run.id,
        externalEventId: `mcp-deliver:${auth.run.id}`,
        event: {
          type: "run.terminal",
          outcome: data.status,
          summary: summaryLines.join("\n"),
          structuredOutput: {
            headline: data.headline,
            deliverables: data.deliverables,
            verification: data.verification,
            recommendActionCard: data.recommend_action_card === true,
          },
          ts: runtime.now().getTime(),
        },
      });

      return mcpOkReply(id, {
        ok: true,
        latched: result.latched ?? false,
        action_card_id: result.actionCardId ?? null,
      });
    }

    case "request_human_decision": {
      const parsed = RequestHumanDecisionSchema.safeParse(args);
      if (!parsed.success) {
        return invalidArgs(
          parsed.error.issues,
          "Invalid request_human_decision args.",
        );
      }
      const data = parsed.data;

      await runtime.appendMessage({
        sessionId: auth.session.id,
        runId: auth.run.id,
        direction: "agent_to_bot",
        kind: "decision_needed",
        externalEventId: eventId("mcp-decision"),
        contentText: `${data.headline}\n\n${data.summary}`,
        payload: { ...data },
        ownerUserId: auth.session.ownerUserId,
      });

      await runtime.database
        .update(backgroundAgentSessions)
        .set({ status: "waiting_human", updatedAt: runtime.now() })
        .where(eq(backgroundAgentSessions.id, auth.session.id));

      const hasChoices = (data.choices?.length ?? 0) > 0;
      const card = await runtime.upsertBackgroundActionCard({
        session: auth.session,
        agent: auth.agent,
        sourceRef: `bg-session:${auth.session.id}`,
        kind: hasChoices ? "decision" : "steps",
        status: "needs_you",
        stopReason: "decision",
        headline: data.headline,
        summary: data.summary,
        ctaLabel: hasChoices ? "Confirm choice" : "Slide to confirm",
        ...(data.recommendation ? { recommendation: data.recommendation } : {}),
        ...(data.safety_note ? { safetyFloor: data.safety_note } : {}),
        ...(hasChoices && data.choices
          ? { preview: { type: "choices", options: data.choices } }
          : {}),
        icons: ["approval", "bot"],
      });

      return mcpOkReply(id, {
        ok: true,
        status: "waiting_human",
        action_card_id: card?.id ?? null,
      });
    }

    default:
      return {
        status: 200,
        body: jsonRpcError(id, -32602, `Unknown session MCP tool "${name}".`),
      };
  }
}
