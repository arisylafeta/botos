import { OPEN_SESSION_STATUSES } from "@openbot/shared/background-agents";
import { and, eq } from "drizzle-orm";
import {
  type BackgroundAgentRow,
  type BackgroundAgentSessionRow,
  backgroundAgentMessages,
} from "../../db/schema";
import type { BgAgentEvent } from "../drivers/types";
import { verifyConnectionAuth, verifySessionAuth } from "./auth";
import {
  auditCallbackReceived,
  authErrorResponse,
  type CallbackHttpResult,
  type CallbackIngressContext,
  headersToLowerRecord,
  parseJsonObjectBody,
  sha256Hex,
} from "./types";

const OPEN_SESSION_STATUS_SET: ReadonlySet<string> = new Set(
  OPEN_SESSION_STATUSES,
);

/** Handles signed session callbacks (`POST /api/background-agents/callbacks/:sessionId`). */
export async function handleSessionWebhook(
  ctx: CallbackIngressContext,
  input: { sessionId: string; rawBody: string; headers: Headers },
): Promise<CallbackHttpResult> {
  const { runtime } = ctx;
  const auth = await verifySessionAuth(ctx, {
    sessionId: input.sessionId,
    rawBody: input.rawBody,
    headers: input.headers,
    channel: "webhook",
  });
  if (!auth.ok) return authErrorResponse(auth);

  // Strict replay dedup check BEFORE parsing or executing any side effect.
  const [existingDedup] = await runtime.database
    .select({ id: backgroundAgentMessages.id })
    .from(backgroundAgentMessages)
    .where(
      and(
        eq(backgroundAgentMessages.sessionId, auth.session.id),
        eq(backgroundAgentMessages.externalEventId, auth.dedupKey),
      ),
    )
    .limit(1);

  if (existingDedup) {
    return { status: 200, body: { ok: true, deduplicated: true } };
  }

  const parsedBody = parseJsonObjectBody(input.rawBody);
  if (!parsedBody.ok) {
    return { status: 400, body: { error: parsedBody.error } };
  }
  const parsed = parsedBody.data;

  await auditCallbackReceived(ctx, {
    targetType: "background_agent_session",
    targetId: auth.session.id,
    actorUserId: auth.session.ownerUserId,
    initiator: auth.assertion.initiator,
    payload: {
      channel: "webhook",
      authMethod: auth.authMethod,
      runId: auth.run.id,
    },
  });

  const record = (event: BgAgentEvent, externalEventId = auth.dedupKey) =>
    runtime.recordEvent({
      sessionId: auth.session.id,
      runId: auth.run.id,
      externalEventId,
      event,
    });

  const driver = runtime.driverRegistry.get(auth.agent.driver);
  if (driver?.ingestWebhook) {
    const driverEvents = await driver
      .ingestWebhook(input.rawBody, headersToLowerRecord(input.headers))
      .catch(() => [] as BgAgentEvent[]);
    if (driverEvents.length > 0) {
      let latched = false;
      for (let idx = 0; idx < driverEvents.length; idx += 1) {
        const ev = driverEvents[idx];
        if (!ev) continue;
        const res = await record(
          ev,
          idx === 0 ? auth.dedupKey : `${auth.dedupKey}:${idx}`,
        );
        if (res.latched) latched = true;
      }
      return {
        status: 200,
        body: { ok: true, events: driverEvents.length, latched },
      };
    }
  }

  const ts = runtime.now().getTime();
  const kind = String(
    parsed.type ?? parsed.event ?? parsed.kind ?? parsed.status ?? "progress",
  );
  const summary =
    typeof parsed.summary === "string"
      ? parsed.summary
      : typeof parsed.message === "string"
        ? parsed.message
        : typeof parsed.text === "string"
          ? parsed.text
          : "";

  const recordTerminal = async (
    event: Extract<BgAgentEvent, { type: "run.terminal" }>,
  ): Promise<CallbackHttpResult> => {
    const res = await record(event);
    return { status: 200, body: { ok: true, latched: res.latched ?? false } };
  };

  if (kind === "completed" || kind === "done" || kind === "run.terminal") {
    const outcomeRaw =
      typeof parsed.outcome === "string" ? parsed.outcome : "completed";
    const outcome =
      outcomeRaw === "failed" || outcomeRaw === "cancelled"
        ? outcomeRaw
        : "completed";
    return recordTerminal({
      type: "run.terminal",
      outcome,
      summary: summary || undefined,
      error: typeof parsed.error === "string" ? parsed.error : undefined,
      structuredOutput: parsed.structuredOutput ?? parsed.result,
      ts,
    });
  }

  if (kind === "failed" || kind === "error") {
    return recordTerminal({
      type: "run.terminal",
      outcome: "failed",
      error:
        typeof parsed.error === "string"
          ? parsed.error
          : summary || "Background agent run failed.",
      ts,
    });
  }

  if (kind === "cancelled" || kind === "canceled") {
    return recordTerminal({
      type: "run.terminal",
      outcome: "cancelled",
      summary: summary || undefined,
      ts,
    });
  }

  if (kind === "question" || kind === "input_required") {
    const requestId =
      typeof parsed.requestId === "string"
        ? parsed.requestId
        : `wh-q-${sha256Hex(auth.dedupKey).slice(0, 10)}`;
    await record({
      type: "input.requested",
      requestId,
      prompt: summary || "Background agent needs input.",
      choices: Array.isArray(parsed.choices)
        ? parsed.choices.map(String)
        : undefined,
      inputKind: "question",
      ts,
    });
    return { status: 200, body: { ok: true } };
  }

  if (kind === "usage") {
    const outcome = await record({
      type: "usage",
      inputTokens:
        typeof parsed.inputTokens === "number" ? parsed.inputTokens : undefined,
      outputTokens:
        typeof parsed.outputTokens === "number"
          ? parsed.outputTokens
          : undefined,
      costUsdMicros:
        typeof parsed.costUsdMicros === "number"
          ? parsed.costUsdMicros
          : undefined,
      ts,
    });
    return {
      status: 200,
      body: {
        ok: true,
        ...(outcome.deduplicated ? { deduplicated: true } : {}),
      },
    };
  }

  const { inserted } = await runtime.appendMessage({
    sessionId: auth.session.id,
    runId: auth.run.id,
    direction: "system",
    kind: "progress",
    externalEventId: auth.dedupKey,
    contentText: summary || `Webhook event: ${kind}`,
    payload: parsed,
    ownerUserId: auth.session.ownerUserId,
  });
  if (!inserted) {
    return { status: 200, body: { ok: true, deduplicated: true } };
  }
  runtime.streamBus.publishProgressDebounced(auth.session.ownerUserId, {
    type: "progress",
    sessionId: auth.session.id,
    runId: auth.run.id,
    summary: (summary || kind).slice(0, 400),
    ts: runtime.now().toISOString(),
  });
  return { status: 200, body: { ok: true } };
}

/**
 * Handles connection-scoped proactive notifications (`POST /callbacks/connections/:id`
 * and `notify_bot` MCP tool). Strictly bound to either an existing open session owned by
 * this agent or the server-bound `(owner_user_id, default_bot_id)` canonical direct thread.
 */
export async function handleProactiveNotify(
  ctx: CallbackIngressContext,
  input: {
    agent: BackgroundAgentRow;
    message: string;
    title?: string;
    severity?: "info" | "warn" | "urgent";
    sessionId?: string;
    dedupKey?: string;
    channel: string;
  },
): Promise<
  | { ok: true; sessionId: string; woken: boolean; deduplicated?: boolean }
  | { ok: false; status: number; error: string }
> {
  const { runtime } = ctx;
  const fail = (status: number, error: string) => ({
    ok: false as const,
    status,
    error,
  });

  if (!input.agent.allowProactiveNotify) {
    return fail(
      403,
      "Proactive notifications are disabled for this Background Agent.",
    );
  }

  let targetSession: BackgroundAgentSessionRow;
  if (input.sessionId) {
    const loaded = await runtime.loadSessionAndAgent(input.sessionId);
    if (!loaded || loaded.session.backgroundAgentId !== input.agent.id) {
      return fail(
        403,
        "That session_id does not belong to this Background Agent connection.",
      );
    }
    if (!OPEN_SESSION_STATUS_SET.has(loaded.session.status)) {
      return fail(
        409,
        "Cannot post proactive notifications to a closed session.",
      );
    }
    targetSession = loaded.session;
  } else {
    const { ownerUserId, defaultBotId } = input.agent;
    if (!ownerUserId || !defaultBotId) {
      return fail(
        422,
        "No default Bot is bound to this Background Agent. Have a Bot message this agent first or configure default_bot_id.",
      );
    }

    const existingSessions = await runtime.listSessions(
      { id: ownerUserId, role: "user" },
      {
        backgroundAgentId: input.agent.id,
        botId: defaultBotId,
        openOnly: true,
        limit: 1,
      },
    );

    let targetSessionId = existingSessions[0]?.id;
    if (!targetSessionId) {
      const direct = runtime.resolveDirectThread
        ? await runtime.resolveDirectThread(ownerUserId, defaultBotId)
        : null;
      if (!direct) {
        return fail(
          422,
          "Could not resolve the canonical direct conversation for default_bot_id.",
        );
      }
      const created = await runtime.createSession({
        actor: { id: ownerUserId, role: "user" },
        backgroundAgentId: input.agent.id,
        botId: defaultBotId,
        originThreadId: direct.threadId,
        originChannelId: direct.channelId,
        originInitiator: { kind: "background_agent", id: input.agent.id },
        handoffDepth: 1,
        title: input.title?.trim() || `${input.agent.name} notification`,
        callbackMode: "wake_bot",
        ...(input.title?.trim() ? { metadata: { externalTitle: true } } : {}),
      });
      targetSessionId = created.id;
    }

    const loaded = await runtime.loadSessionAndAgent(targetSessionId);
    if (!loaded) return fail(500, "Failed to load notification session.");
    targetSession = loaded.session;
  }

  const { inserted } = await runtime.appendMessage({
    sessionId: targetSession.id,
    direction: "agent_to_bot",
    kind: "proactive_notify",
    externalEventId: input.dedupKey ?? null,
    contentText: input.title
      ? `${input.title}\n\n${input.message}`
      : input.message,
    payload: {
      title: input.title,
      severity: input.severity ?? "info",
      channel: input.channel,
    },
    ownerUserId: targetSession.ownerUserId,
  });

  if (!inserted) {
    return {
      ok: true,
      sessionId: targetSession.id,
      woken: false,
      deduplicated: true,
    };
  }

  const wake = await runtime.scheduleBotWakeupOrTripBreaker({
    session: targetSession,
    agent: input.agent,
    reason: `proactive_notify:${input.channel}`,
  });

  return { ok: true, sessionId: targetSession.id, woken: wake.woken };
}

export async function handleConnectionWebhook(
  ctx: CallbackIngressContext,
  input: { backgroundAgentId: string; rawBody: string; headers: Headers },
): Promise<CallbackHttpResult> {
  const auth = await verifyConnectionAuth(ctx, {
    backgroundAgentId: input.backgroundAgentId,
    rawBody: input.rawBody,
    headers: input.headers,
    channel: "webhook_connection",
  });
  if (!auth.ok) return authErrorResponse(auth);

  const parsedBody = parseJsonObjectBody(input.rawBody);
  if (!parsedBody.ok) {
    return { status: 400, body: { error: parsedBody.error } };
  }
  const parsed = parsedBody.data;

  await auditCallbackReceived(ctx, {
    targetType: "background_agent",
    targetId: auth.agent.id,
    actorUserId: auth.agent.ownerUserId,
    payload: { channel: "webhook_connection", authMethod: auth.authMethod },
  });

  const message =
    typeof parsed.message === "string"
      ? parsed.message
      : typeof parsed.summary === "string"
        ? parsed.summary
        : JSON.stringify(parsed);
  const title = typeof parsed.title === "string" ? parsed.title : undefined;
  const sessionId =
    typeof parsed.session_id === "string"
      ? parsed.session_id
      : typeof parsed.sessionId === "string"
        ? parsed.sessionId
        : undefined;
  const severity =
    parsed.severity === "warn" || parsed.severity === "urgent"
      ? parsed.severity
      : "info";

  const result = await handleProactiveNotify(ctx, {
    agent: auth.agent,
    message,
    title,
    severity,
    sessionId,
    dedupKey: auth.dedupKey,
    channel: "webhook_connection",
  });

  return result.ok
    ? { status: 200, body: result }
    : { status: result.status, body: { error: result.error } };
}
