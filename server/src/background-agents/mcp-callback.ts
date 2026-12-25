import { and, asc, eq, inArray, sql } from "drizzle-orm";
import postgres from "postgres";
import { z } from "zod";
import { recordAuditEvent } from "../audit";
import { backgroundAgentMessages, backgroundAgentSessions } from "../db/schema";
import type { BgCallbackIngress } from "./callbacks";
import {
  type BackgroundAgentRuntime,
  BG_REPLY_NOTIFY_CHANNEL,
} from "./runtime";

const DEFAULT_INLINE_WAIT_MS = 90_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const CAS_WIN_SETTLE_POLL_MS = 20;
const CAS_WIN_SETTLE_MAX_MS = 2_000;

const ReportProgressSchema = z.object({
  summary: z.string().trim().min(1).max(4_000),
  step: z.number().int().min(1).optional(),
  total_steps: z.number().int().min(1).optional(),
  percent: z.number().min(0).max(100).optional(),
});

const AskBotSchema = z.object({
  question: z.string().trim().min(1).max(8_000),
  context: z.string().max(8_000).optional(),
  options: z.array(z.string().min(1).max(200)).max(6).optional(),
  blocking: z.boolean().default(false),
});

const DeliverResultSchema = z.object({
  status: z.enum(["completed", "failed", "cancelled"]).default("completed"),
  headline: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(16_000),
  deliverables: z.array(z.string().max(500)).max(20).optional(),
  verification: z.string().max(4_000).optional(),
  recommend_action_card: z.boolean().optional(),
});

const RequestHumanDecisionSchema = z.object({
  headline: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(1_000),
  choices: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(64),
        title: z.string().trim().min(1).max(120),
        meta: z.string().max(160).default(""),
      }),
    )
    .max(6)
    .optional(),
  recommendation: z.string().max(400).optional(),
  safety_note: z.string().max(400).optional(),
});

const NotifyBotSchema = z.object({
  message: z.string().trim().min(1).max(16_000),
  title: z.string().trim().max(160).optional(),
  severity: z.enum(["info", "warn", "urgent"]).default("info"),
  session_id: z.string().trim().min(1).optional(),
});

const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type McpCallbackServerDeps = {
  runtime: BackgroundAgentRuntime;
  ingress: BgCallbackIngress;
  /** Postgres URL for dedicated `LISTEN openbot_bg_reply` in blocking `ask_bot` (optional; falls back to polling). */
  databaseUrl?: string;
  /** Override 90s inline wait window (useful in fast concurrency tests). */
  inlineWaitMs?: number;
  /** Override 2s poll backstop interval (useful in fast concurrency tests). */
  pollIntervalMs?: number;
};

const SESSION_MCP_TOOLS = [
  {
    name: "report_progress",
    description:
      "Stream a non-blocking progress update to the user and Action Board without waking the Bot.",
    inputSchema: {
      type: "object",
      required: ["summary"],
      properties: {
        summary: { type: "string" },
        step: { type: "integer" },
        total_steps: { type: "integer" },
        percent: { type: "number" },
      },
    },
  },
  {
    name: "ask_bot",
    description:
      "Ask the supervising SupaBots Bot a question mid-run. Set blocking=true to wait up to 90s for an inline reply.",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string" },
        context: { type: "string" },
        options: { type: "array", items: { type: "string" } },
        blocking: { type: "boolean" },
      },
    },
  },
  {
    name: "deliver_result",
    description:
      "Deliver your final outcome for this run. Triggers independent git diff verification and wakes the Bot once.",
    inputSchema: {
      type: "object",
      required: ["headline", "summary"],
      properties: {
        status: { type: "string", enum: ["completed", "failed", "cancelled"] },
        headline: { type: "string" },
        summary: { type: "string" },
        deliverables: { type: "array", items: { type: "string" } },
        verification: { type: "string" },
        recommend_action_card: { type: "boolean" },
      },
    },
  },
  {
    name: "request_human_decision",
    description:
      "Escalate a boundary or product decision directly to the human on the /board Action Board.",
    inputSchema: {
      type: "object",
      required: ["headline", "summary"],
      properties: {
        headline: { type: "string" },
        summary: { type: "string" },
        choices: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "title"],
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              meta: { type: "string" },
            },
          },
        },
        recommendation: { type: "string" },
        safety_note: { type: "string" },
      },
    },
  },
] as const;

const CONNECTION_MCP_TOOLS = [
  {
    name: "notify_bot",
    description:
      "Send a proactive message or reply to the SupaBots Bot bound to this Background Agent (or to a specific session_id belonging to this agent).",
    inputSchema: {
      type: "object",
      required: ["message"],
      properties: {
        message: { type: "string" },
        title: { type: "string" },
        severity: { type: "string", enum: ["info", "warn", "urgent"] },
        session_id: { type: "string" },
      },
    },
  },
] as const;

function jsonRpcResult(
  id: string | number | null | undefined,
  result: unknown,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function jsonRpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function mcpToolResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: typeof payload === "string" ? payload : JSON.stringify(payload),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

export type McpCallbackServer = ReturnType<typeof createMcpCallbackServer>;

export function createMcpCallbackServer(deps: McpCallbackServerDeps) {
  const { runtime, ingress } = deps;
  const inlineWaitMs = deps.inlineWaitMs ?? DEFAULT_INLINE_WAIT_MS;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  let closing = false;
  const activeListenClients = new Set<ReturnType<typeof postgres>>();
  const activeWaitWakers = new Set<() => void>();

  async function findReplyForQuestion(
    sessionId: string,
    questionId: string,
  ): Promise<{ id: string; contentText: string } | null> {
    const [reply] = await runtime.database
      .select({
        id: backgroundAgentMessages.id,
        contentText: backgroundAgentMessages.contentText,
      })
      .from(backgroundAgentMessages)
      .where(
        and(
          eq(backgroundAgentMessages.sessionId, sessionId),
          eq(backgroundAgentMessages.inReplyToId, questionId),
          inArray(backgroundAgentMessages.direction, [
            "bot_to_agent",
            "human_to_agent",
          ]),
          // STRICT inline-only filter: deferred replies (from `replyToSession` after CAS expiry)
          // carry `payload.inline !== true` and MUST NEVER also be returned inline!
          sql`(${backgroundAgentMessages.payload}->>'inline') = 'true'`,
        ),
      )
      .orderBy(asc(backgroundAgentMessages.seq))
      .limit(1);
    return reply ?? null;
  }

  /**
   * Cross-replica race-free blocking wait for `ask_bot({ blocking: true })`:
   * Uses `LISTEN openbot_bg_reply` (+ poll backstop) up to `inlineWaitMs`, then performs an
   * atomic Postgres CAS (`UPDATE ... SET inline_wait_expires_at = NULL WHERE id = $1 AND
   * inline_wait_expires_at IS NOT NULL RETURNING id`) so inline answer vs timeout follow-up
   * are strictly mutually exclusive across replicas!
   */
  async function waitForInlineReply(input: {
    sessionId: string;
    questionId: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<
    | { answered: true; inline: true; answer: string; replyId: string }
    | { answered: false; timedOut: true }
  > {
    const deadline = Date.now() + input.timeoutMs;
    let wakeResolve: (() => void) | null = null;
    const triggerWake = () => {
      const fn = wakeResolve;
      wakeResolve = null;
      fn?.();
    };
    const onAbort = () => {
      triggerWake();
    };
    activeWaitWakers.add(triggerWake);
    if (closing || input.signal?.aborted) {
      activeWaitWakers.delete(triggerWake);
      // Already aborted or shutting down: clear inline wait CAS immediately so any future reply goes deferred.
      await runtime.database
        .update(backgroundAgentMessages)
        .set({ inlineWaitExpiresAt: null })
        .where(
          and(
            eq(backgroundAgentMessages.id, input.questionId),
            eq(backgroundAgentMessages.sessionId, input.sessionId),
            sql`${backgroundAgentMessages.inlineWaitExpiresAt} IS NOT NULL`,
          ),
        )
        .catch(() => {});
      return { answered: false, timedOut: true };
    }
    if (input.signal) {
      input.signal.addEventListener("abort", onAbort, { once: true });
    }

    let listenClient: ReturnType<typeof postgres> | null = null;
    if (deps.databaseUrl && !closing) {
      try {
        listenClient = postgres(deps.databaseUrl, {
          max: 1,
          onnotice: () => {},
        });
        activeListenClients.add(listenClient);
        await listenClient.listen(BG_REPLY_NOTIFY_CHANNEL, (payload) => {
          try {
            const parsed = JSON.parse(payload) as {
              sessionId?: string;
              questionId?: string;
            };
            if (
              parsed.sessionId === input.sessionId &&
              parsed.questionId === input.questionId
            ) {
              triggerWake();
            }
          } catch {
            triggerWake();
          }
        });
      } catch {
        // Fall back seamlessly to DB poll backstop if LISTEN cannot open.
        if (listenClient) {
          activeListenClients.delete(listenClient);
          await listenClient.end({ timeout: 1 }).catch(() => {});
          listenClient = null;
        }
      }
    }

    try {
      while (true) {
        const reply = await findReplyForQuestion(
          input.sessionId,
          input.questionId,
        );
        if (reply) {
          return {
            answered: true,
            inline: true,
            answer: reply.contentText,
            replyId: reply.id,
          };
        }

        if (closing || input.signal?.aborted) break;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;

        const waitSlice = Math.min(remaining, pollIntervalMs);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            wakeResolve = null;
            resolve();
          }, waitSlice);
          wakeResolve = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }

      // Timeout or abort reached: atomically claim timeout via DB CAS on `inline_wait_expires_at`!
      const [claimedTimeout] = await runtime.database
        .update(backgroundAgentMessages)
        .set({ inlineWaitExpiresAt: null })
        .where(
          and(
            eq(backgroundAgentMessages.id, input.questionId),
            eq(backgroundAgentMessages.sessionId, input.sessionId),
            sql`${backgroundAgentMessages.inlineWaitExpiresAt} IS NOT NULL`,
          ),
        )
        .returning({ id: backgroundAgentMessages.id });

      if (claimedTimeout || closing || input.signal?.aborted) {
        // WE won the CAS (or caller disconnected / server closing): return timeout cleanly.
        return { answered: false, timedOut: true };
      }

      // CAS returned 0 rows -> a Bot/human reply cleared `inline_wait_expires_at` milliseconds ago!
      // Wait briefly for that transaction's inline reply insert to commit and return it inline.
      const settleDeadline = Date.now() + CAS_WIN_SETTLE_MAX_MS;
      while (Date.now() < settleDeadline) {
        const wonReply = await findReplyForQuestion(
          input.sessionId,
          input.questionId,
        );
        if (wonReply) {
          return {
            answered: true,
            inline: true,
            answer: wonReply.contentText,
            replyId: wonReply.id,
          };
        }
        await new Promise((resolve) =>
          setTimeout(resolve, CAS_WIN_SETTLE_POLL_MS),
        );
      }

      return { answered: false, timedOut: true };
    } finally {
      activeWaitWakers.delete(triggerWake);
      input.signal?.removeEventListener("abort", onAbort);
      if (listenClient) {
        activeListenClients.delete(listenClient);
        await listenClient.end({ timeout: 2 }).catch(() => {});
      }
    }
  }

  /**
   * Handles `POST /api/background-agents/mcp/:sessionId` (ephemeral session-locked MCP).
   */
  async function handleSessionMcp(input: {
    sessionId: string;
    rawBody: string;
    headers: Headers;
    signal?: AbortSignal;
  }): Promise<{
    status: number;
    body: Record<string, unknown>;
    retryAfterSec?: number;
  }> {
    const auth = await ingress.verifySessionAuth({
      sessionId: input.sessionId,
      rawBody: input.rawBody,
      headers: input.headers,
      channel: "mcp",
      requirePerRunNonceOnly: true,
    });
    if (!auth.ok) {
      return {
        status: auth.status,
        body: { error: auth.error },
        ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}),
      };
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(input.rawBody);
    } catch {
      return {
        status: 400,
        body: jsonRpcError(null, -32700, "Parse error: invalid JSON."),
      };
    }

    const rpc = JsonRpcRequestSchema.safeParse(rawJson);
    if (!rpc.success) {
      return {
        status: 400,
        body: jsonRpcError(null, -32600, "Invalid JSON-RPC 2.0 request."),
      };
    }

    const { id, method, params = {} } = rpc.data;

    if (method === "initialize") {
      return {
        status: 200,
        body: jsonRpcResult(id, {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: {
            name: "supabots-background-agent-session",
            version: "1.0.0",
          },
        }),
      };
    }
    if (method === "notifications/initialized" || method === "ping") {
      return { status: 200, body: jsonRpcResult(id, {}) };
    }
    if (method === "tools/list") {
      return {
        status: 200,
        body: jsonRpcResult(id, { tools: SESSION_MCP_TOOLS }),
      };
    }
    if (method !== "tools/call") {
      return {
        status: 200,
        body: jsonRpcError(id, -32601, `Method "${method}" not found.`),
      };
    }

    const toolName = typeof params.name === "string" ? params.name : "";
    const toolArgs = params.arguments ?? {};

    await recordAuditEvent(runtime.auditStore, {
      eventType: "bg_agent.callback_received",
      targetType: "background_agent_session",
      targetId: auth.session.id,
      actorUserId: auth.session.ownerUserId,
      initiator: auth.assertion.initiator,
      payload: {
        channel: "mcp",
        tool: toolName,
        runId: auth.run.id,
      },
    }).catch(() => {});

    switch (toolName) {
      case "report_progress": {
        const parsed = ReportProgressSchema.safeParse(toolArgs);
        if (!parsed.success) {
          return {
            status: 200,
            body: jsonRpcResult(
              id,
              mcpToolResult(
                {
                  error:
                    parsed.error.issues[0]?.message ?? "Invalid progress args.",
                },
                true,
              ),
            ),
          };
        }
        const { summary, step, total_steps, percent } = parsed.data;
        await runtime.appendMessage({
          sessionId: auth.session.id,
          runId: auth.run.id,
          direction: "system",
          kind: "progress",
          externalEventId:
            id !== undefined && id !== null
              ? `mcp-progress:${auth.run.id}:${String(id)}`
              : null,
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
        // ZERO Bot LLM wakeup!
        return {
          status: 200,
          body: jsonRpcResult(
            id,
            mcpToolResult({ ok: true, delivered: "progress" }),
          ),
        };
      }

      case "ask_bot": {
        const parsed = AskBotSchema.safeParse(toolArgs);
        if (!parsed.success) {
          return {
            status: 200,
            body: jsonRpcResult(
              id,
              mcpToolResult(
                {
                  error:
                    parsed.error.issues[0]?.message ?? "Invalid ask_bot args.",
                },
                true,
              ),
            ),
          };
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
          externalEventId:
            id !== undefined && id !== null
              ? `mcp-ask:${auth.run.id}:${String(id)}`
              : null,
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
          return {
            status: 200,
            body: jsonRpcResult(
              id,
              mcpToolResult({ ok: true, deduplicated: true }),
            ),
          };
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
          return {
            status: 200,
            body: jsonRpcResult(
              id,
              mcpToolResult({
                ok: false,
                answered: false,
                loop_breaker_tripped: true,
                message:
                  "Automatic Bot wakeup limit reached; escalated to human on Action Board.",
              }),
            ),
          };
        }

        if (!blocking) {
          return {
            status: 200,
            body: jsonRpcResult(
              id,
              mcpToolResult({
                ok: true,
                queued: true,
                question_id: message.id,
              }),
            ),
          };
        }

        const waited = await waitForInlineReply({
          sessionId: auth.session.id,
          questionId: message.id,
          timeoutMs: inlineWaitMs,
          signal: input.signal,
        });

        if (waited.answered) {
          return {
            status: 200,
            body: jsonRpcResult(
              id,
              mcpToolResult({
                ok: true,
                answered: true,
                inline: true,
                question_id: message.id,
                reply_id: waited.replyId,
                answer: waited.answer,
              }),
            ),
          };
        }

        return {
          status: 200,
          body: jsonRpcResult(
            id,
            mcpToolResult({
              ok: true,
              answered: false,
              timed_out: true,
              question_id: message.id,
              message:
                "Bot did not answer within the inline wait window; any later reply will arrive as a follow-up.",
            }),
          ),
        };
      }

      case "deliver_result": {
        const parsed = DeliverResultSchema.safeParse(toolArgs);
        if (!parsed.success) {
          return {
            status: 200,
            body: jsonRpcResult(
              id,
              mcpToolResult(
                {
                  error:
                    parsed.error.issues[0]?.message ??
                    "Invalid deliver_result args.",
                },
                true,
              ),
            ),
          };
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

        return {
          status: 200,
          body: jsonRpcResult(
            id,
            mcpToolResult({
              ok: true,
              latched: result.latched ?? false,
              action_card_id: result.actionCardId ?? null,
            }),
          ),
        };
      }

      case "request_human_decision": {
        const parsed = RequestHumanDecisionSchema.safeParse(toolArgs);
        if (!parsed.success) {
          return {
            status: 200,
            body: jsonRpcResult(
              id,
              mcpToolResult(
                {
                  error:
                    parsed.error.issues[0]?.message ??
                    "Invalid request_human_decision args.",
                },
                true,
              ),
            ),
          };
        }
        const data = parsed.data;

        await runtime.appendMessage({
          sessionId: auth.session.id,
          runId: auth.run.id,
          direction: "agent_to_bot",
          kind: "decision_needed",
          externalEventId:
            id !== undefined && id !== null
              ? `mcp-decision:${auth.run.id}:${String(id)}`
              : null,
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
          kind: hasChoices ? "choice" : "steps",
          status: "needs_you",
          stopReason: "decision",
          headline: data.headline,
          summary: data.summary,
          ctaLabel: hasChoices ? "Confirm choice" : "Slide to confirm",
          ...(data.recommendation
            ? { recommendation: data.recommendation }
            : {}),
          ...(data.safety_note ? { safetyFloor: data.safety_note } : {}),
          ...(hasChoices && data.choices
            ? {
                preview: {
                  type: "choices",
                  options: data.choices,
                },
              }
            : {}),
          icons: ["approval", "bot"],
        });

        return {
          status: 200,
          body: jsonRpcResult(
            id,
            mcpToolResult({
              ok: true,
              status: "waiting_human",
              action_card_id: card?.id ?? null,
            }),
          ),
        };
      }

      default:
        return {
          status: 200,
          body: jsonRpcError(
            id,
            -32602,
            `Unknown session MCP tool "${toolName}".`,
          ),
        };
    }
  }

  /**
   * Handles `POST /api/background-agents/mcp/connections/:backgroundAgentId`
   * (static Bearer `obot_bga_...` Streamable HTTP MCP for remote Hermes / OpenClaw).
   */
  async function handleConnectionMcp(input: {
    backgroundAgentId: string;
    rawBody: string;
    headers: Headers;
  }): Promise<{
    status: number;
    body: Record<string, unknown>;
    retryAfterSec?: number;
  }> {
    const auth = await ingress.verifyConnectionAuth({
      backgroundAgentId: input.backgroundAgentId,
      rawBody: input.rawBody,
      headers: input.headers,
      channel: "mcp_connection",
      requireBearerToken: true,
    });
    if (!auth.ok) {
      return {
        status: auth.status,
        body: { error: auth.error },
        ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}),
      };
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(input.rawBody);
    } catch {
      return {
        status: 400,
        body: jsonRpcError(null, -32700, "Parse error: invalid JSON."),
      };
    }

    const rpc = JsonRpcRequestSchema.safeParse(rawJson);
    if (!rpc.success) {
      return {
        status: 400,
        body: jsonRpcError(null, -32600, "Invalid JSON-RPC 2.0 request."),
      };
    }

    const { id, method, params = {} } = rpc.data;

    if (method === "initialize") {
      return {
        status: 200,
        body: jsonRpcResult(id, {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: {
            name: "supabots-background-agent-connection",
            version: "1.0.0",
          },
        }),
      };
    }
    if (method === "notifications/initialized" || method === "ping") {
      return { status: 200, body: jsonRpcResult(id, {}) };
    }
    if (method === "tools/list") {
      return {
        status: 200,
        body: jsonRpcResult(id, { tools: CONNECTION_MCP_TOOLS }),
      };
    }
    if (method !== "tools/call") {
      return {
        status: 200,
        body: jsonRpcError(id, -32601, `Method "${method}" not found.`),
      };
    }

    const toolName = typeof params.name === "string" ? params.name : "";
    if (toolName !== "notify_bot") {
      return {
        status: 200,
        body: jsonRpcError(
          id,
          -32602,
          `Unknown connection MCP tool "${toolName}".`,
        ),
      };
    }

    const parsed = NotifyBotSchema.safeParse(params.arguments ?? {});
    if (!parsed.success) {
      return {
        status: 200,
        body: jsonRpcResult(
          id,
          mcpToolResult(
            {
              error:
                parsed.error.issues[0]?.message ?? "Invalid notify_bot args.",
            },
            true,
          ),
        ),
      };
    }

    await recordAuditEvent(runtime.auditStore, {
      eventType: "bg_agent.callback_received",
      targetType: "background_agent",
      targetId: auth.agent.id,
      ...(auth.agent.ownerUserId
        ? { actorUserId: auth.agent.ownerUserId }
        : {}),
      payload: {
        channel: "mcp_connection",
        tool: "notify_bot",
        ...(auth.hermesProfile ? { hermesProfile: auth.hermesProfile } : {}),
      },
    }).catch(() => {});

    const notifyResult = await ingress.handleProactiveNotify({
      agent: auth.agent,
      message: parsed.data.message,
      title: parsed.data.title,
      severity: parsed.data.severity,
      sessionId: parsed.data.session_id,
      dedupKey:
        id !== undefined && id !== null
          ? `mcp-notify:${auth.agent.id}:${String(id)}`
          : auth.dedupKey,
      channel: "mcp_connection",
    });

    if (!notifyResult.ok) {
      return {
        status: 200,
        body: jsonRpcResult(
          id,
          mcpToolResult({ ok: false, error: notifyResult.error }, true),
        ),
      };
    }

    return {
      status: 200,
      body: jsonRpcResult(id, mcpToolResult(notifyResult)),
    };
  }

  async function close(): Promise<void> {
    closing = true;
    const wakers = Array.from(activeWaitWakers);
    activeWaitWakers.clear();
    for (const wake of wakers) {
      try {
        wake();
      } catch {
        // Best-effort wakeup on shutdown.
      }
    }
    const clients = Array.from(activeListenClients);
    activeListenClients.clear();
    if (clients.length > 0) {
      await Promise.allSettled(
        clients.map((client) => client.end({ timeout: 2 }).catch(() => {})),
      );
    }
  }

  return {
    handleSessionMcp,
    handleConnectionMcp,
    waitForInlineReply,
    close,
  };
}
