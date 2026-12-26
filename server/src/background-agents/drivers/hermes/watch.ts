import {
  emitHermesTerminalStatus,
  type HermesWatchState,
  mapHermesSseEvent,
  trackHermesSessionRotation,
} from "../hermes-sse-mapper";
import { readHttpErrorBody, sleepWithAbort } from "../shared/http-utils";
import {
  asNonEmptyString,
  errorMessage,
  isRecord,
  parseJsonObject,
} from "../shared/json-utils";
import { iterateSseFrames } from "../shared/stream-utils";
import type { BgAgentEvent, DriverConnectionContext } from "../types";
import {
  buildHermesHeaders,
  buildHermesUrl,
  HermesDriverError,
  resolveHermesAuth,
  throwIfHermesUnauthorized,
} from "./protocol";

export interface HermesWatchRef {
  sessionId: string;
  runId: string;
  externalSessionId: string;
  externalRunId: string;
  cursor?: string;
}

export interface HermesWatchOptions {
  reconnectDelayMs: number;
  maxReconnectAttempts: number;
}

export async function watchHermesRun(
  ctx: DriverConnectionContext,
  ref: HermesWatchRef,
  onEvent: (e: BgAgentEvent) => void,
  signal: AbortSignal,
  opts: HermesWatchOptions,
): Promise<void> {
  const { profile, token, fetchFn } = resolveHermesAuth(ctx);
  const encodedRunId = encodeURIComponent(ref.externalRunId);
  const eventsUrl = buildHermesUrl(
    ctx.endpointUrl,
    `/v1/runs/${encodedRunId}/events`,
    profile,
  );
  const statusUrl = buildHermesUrl(
    ctx.endpointUrl,
    `/v1/runs/${encodedRunId}`,
    profile,
  );

  const state: HermesWatchState = {
    currentSessionId: ref.externalSessionId,
    externalRunId: ref.externalRunId,
    lastCursor: ref.cursor,
    terminalEmitted: false,
    toolSeq: 0,
    activeToolsByName: new Map(),
  };

  const pollStatus = async (): Promise<
    "terminal" | "active" | "unavailable"
  > => {
    try {
      const res = await fetchFn(statusUrl, {
        method: "GET",
        headers: buildHermesHeaders(ctx, token, { Accept: "application/json" }),
        signal,
      });
      await throwIfHermesUnauthorized(res, profile);
      if (!res.ok) return "unavailable";

      trackHermesSessionRotation(
        state,
        res.headers.get("X-Hermes-Session-Id"),
        onEvent,
      );
      const raw: unknown = await res.json();
      if (!isRecord(raw)) return "unavailable";

      const runtime = isRecord(raw.runtime) ? raw.runtime : undefined;
      const model = runtime
        ? asNonEmptyString(runtime.model)
        : asNonEmptyString(raw.model);
      trackHermesSessionRotation(
        state,
        asNonEmptyString(raw.session_id),
        onEvent,
        model,
      );

      return emitHermesTerminalStatus(
        state,
        asNonEmptyString(raw.status),
        raw,
        model,
        Date.now(),
        onEvent,
      )
        ? "terminal"
        : "active";
    } catch (err) {
      if (err instanceof HermesDriverError && err.code === "needs_auth") {
        throw err;
      }
      return "unavailable";
    }
  };

  let consecutiveErrors = 0;

  while (!signal.aborted && !state.terminalEmitted) {
    const reqHeaders = buildHermesHeaders(ctx, token, {
      Accept: "text/event-stream",
      ...(state.lastCursor !== undefined
        ? { "Last-Event-ID": state.lastCursor }
        : {}),
    });

    let res: Response;
    try {
      res = await fetchFn(eventsUrl, {
        method: "GET",
        headers: reqHeaders,
        signal,
      });
    } catch (err) {
      if (signal.aborted) return;
      consecutiveErrors += 1;
      if ((await pollStatus()) === "terminal") return;
      if (consecutiveErrors > opts.maxReconnectAttempts) {
        throw new HermesDriverError(
          `Hermes SSE stream disconnected after ${consecutiveErrors} attempts: ${errorMessage(err)}`,
        );
      }
      await sleepWithAbort(opts.reconnectDelayMs * consecutiveErrors, signal);
      continue;
    }

    await throwIfHermesUnauthorized(res, profile);

    if (!res.ok) {
      if ((await pollStatus()) === "terminal") return;
      const detail = await readHttpErrorBody(res);
      throw new HermesDriverError(
        `Hermes GET /v1/runs/${ref.externalRunId}/events failed (HTTP ${res.status}): ${detail}`,
        { status: res.status },
      );
    }

    trackHermesSessionRotation(
      state,
      res.headers.get("X-Hermes-Session-Id"),
      onEvent,
    );

    let receivedFrameThisAttempt = false;
    if (res.body) {
      try {
        for await (const frame of iterateSseFrames(res.body, signal)) {
          if (signal.aborted) return;
          const rawData = frame.data.trim();
          if (!rawData || rawData === "[DONE]") continue;
          const parsed = parseJsonObject(rawData);
          if (!parsed) continue;
          const eventName = asNonEmptyString(parsed.event) ?? frame.event ?? "";
          if (!eventName) continue;
          receivedFrameThisAttempt = true;
          consecutiveErrors = 0;
          mapHermesSseEvent(state, eventName, parsed, onEvent, frame.id);
          if (state.terminalEmitted) return;
        }
      } catch (err) {
        if (signal.aborted) return;
        consecutiveErrors += 1;
        if (consecutiveErrors > opts.maxReconnectAttempts) {
          throw new HermesDriverError(
            `Hermes SSE stream read failed: ${errorMessage(err)}`,
            { code: "sse_read_failed" },
          );
        }
        await sleepWithAbort(opts.reconnectDelayMs, signal);
        continue;
      }
    }

    if (signal.aborted || state.terminalEmitted) return;
    if ((await pollStatus()) === "terminal" || signal.aborted) return;

    consecutiveErrors = receivedFrameThisAttempt ? 1 : consecutiveErrors + 1;
    if (consecutiveErrors > opts.maxReconnectAttempts) {
      throw new HermesDriverError(
        `Hermes SSE stream for run ${ref.externalRunId} ended without a terminal event after ${opts.maxReconnectAttempts} reconnect attempts.`,
        { code: "sse_disconnected" },
      );
    }
    await sleepWithAbort(opts.reconnectDelayMs, signal);
  }
}
