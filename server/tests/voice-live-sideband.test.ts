import { afterEach, describe, expect, test } from "bun:test";
import type { IncomingMessage } from "node:http";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import {
  type HeadlessTool,
  HeadlessToolsMiddleware,
} from "@openbot/toolkit/headless-tools";
import { Observable } from "rxjs";
import { type WebSocket, WebSocketServer } from "ws";
import {
  createPiVoiceBrainRunner,
  type LiveSidebandEvent,
  LiveSidebandRegistry,
  LiveSidebandSession,
  MAX_COMMENTARY_CHARS,
  MAX_TRANSCRIPT_CHARS,
  MAX_TRANSCRIPT_TURNS,
  splitCommentaryChunks,
  TranscriptRingBuffer,
  type VoiceBrainInput,
} from "../src/voice/live-sideband";

type ReceivedMessage = {
  type: string;
  delegation_id?: string;
  content?: string;
};

interface MockSidebandServer {
  url: string;
  sockets: WebSocket[];
  headers: IncomingMessage["headers"][];
  paths: string[];
  received: ReceivedMessage[];
  waitForSocket: (index?: number, timeoutMs?: number) => Promise<WebSocket>;
  waitForReceived: (
    predicate: (msgs: ReceivedMessage[]) => boolean,
    timeoutMs?: number,
  ) => Promise<ReceivedMessage[]>;
  sendTo: (socket: WebSocket, payload: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

async function createMockSidebandServer(options?: {
  rejectConnections?: boolean;
}): Promise<MockSidebandServer> {
  const sockets: WebSocket[] = [];
  const headers: IncomingMessage["headers"][] = [];
  const paths: string[] = [];
  const received: ReceivedMessage[] = [];
  const socketWaiters: Array<() => void> = [];
  const msgWaiters: Array<() => void> = [];

  const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    verifyClient: options?.rejectConnections ? () => false : undefined,
  });

  await new Promise<void>((resolve) => {
    wss.once("listening", () => resolve());
  });

  wss.on("connection", (ws, req) => {
    sockets.push(ws);
    headers.push(req.headers);
    paths.push(req.url ?? "");
    for (const wake of socketWaiters.splice(0)) wake();

    ws.on("message", (data) => {
      const parsed = JSON.parse(data.toString("utf8")) as ReceivedMessage;
      received.push(parsed);
      for (const wake of msgWaiters.splice(0)) wake();
    });
  });

  const addr = wss.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Expected numeric port from WebSocketServer");
  }

  let closed = false;

  return {
    url: `ws://127.0.0.1:${addr.port}`,
    sockets,
    headers,
    paths,
    received,
    async waitForSocket(index = 0, timeoutMs = 2_000): Promise<WebSocket> {
      const deadline = Date.now() + timeoutMs;
      while (sockets.length <= index) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for WS socket #${index}`);
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 25);
          socketWaiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      return sockets[index]!;
    },
    async waitForReceived(
      predicate: (msgs: ReceivedMessage[]) => boolean,
      timeoutMs = 2_000,
    ): Promise<ReceivedMessage[]> {
      const deadline = Date.now() + timeoutMs;
      while (!predicate(received)) {
        if (Date.now() > deadline) {
          throw new Error(
            `Timed out waiting for WS messages. Got: ${JSON.stringify(received)}`,
          );
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 25);
          msgWaiters.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      return received;
    },
    sendTo(socket: WebSocket, payload: Record<string, unknown>) {
      socket.send(JSON.stringify(payload));
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      for (const sock of sockets) {
        try {
          sock.terminate();
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        wss.close(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 2_000,
  label = "condition",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

const cleanupFns: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop();
    if (fn) await fn();
  }
});

describe("TranscriptRingBuffer", () => {
  test("coalesces consecutive deltas by role with monotonic seq IDs and fresh seq after delegation", () => {
    const buf = new TranscriptRingBuffer();
    buf.appendDelta("user", "Compare ");
    buf.appendDelta("user", "Slack and Linear.");
    buf.appendDelta("assistant", "Checking ");
    buf.appendDelta("assistant", "now.");

    expect(buf.snapshot()).toEqual([
      { seq: 1, role: "user", text: "Compare Slack and Linear." },
      { seq: 2, role: "assistant", text: "Checking now." },
    ]);

    expect(buf.markDelegated()).toBe(2);
    expect(buf.getSinceLastDelegation()).toEqual([]);

    // Another user turn after delegation gets a new monotonic seq.
    buf.appendDelta("user", "Focus on pricing.");
    expect(buf.snapshot().map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(buf.getSinceLastDelegation()).toEqual([
      { seq: 3, role: "user", text: "Focus on pricing." },
    ]);
    expect(buf.latestUserTurn()).toBe("Focus on pricing.");
  });

  test("enforces MAX_TURNS and MAX_CHARS via FIFO eviction while preserving monotonic seq", () => {
    const buf = new TranscriptRingBuffer(
      MAX_TRANSCRIPT_TURNS,
      MAX_TRANSCRIPT_CHARS,
    );
    for (let i = 1; i <= 30; i += 1) {
      buf.appendDelta(i % 2 === 0 ? "assistant" : "user", `turn-${i}`);
    }
    const snap = buf.snapshot();
    expect(snap).toHaveLength(MAX_TRANSCRIPT_TURNS);
    expect(snap[0]!.seq).toBe(7);
    expect(snap[snap.length - 1]!.seq).toBe(30);

    const charBuf = new TranscriptRingBuffer(24, 50);
    charBuf.appendDelta("user", "a".repeat(30));
    charBuf.appendDelta("assistant", "b".repeat(30));
    const charSnap = charBuf.snapshot();
    expect(charSnap).toHaveLength(1);
    expect(charSnap[0]!.role).toBe("assistant");
    expect(charSnap[0]!.text).toBe("b".repeat(30));
  });
});

describe("createPiVoiceBrainRunner", () => {
  test("instantiates fresh agent per run, emits intermediate findings, and aborts via unsubscribe + abortRun", async () => {
    let createdCount = 0;
    let unsubscribed = false;
    let abortRunCalled = false;

    const runner = createPiVoiceBrainRunner(({ systemPrompt }) => {
      createdCount += 1;
      expect(systemPrompt).toContain("system");
      if (createdCount === 1) {
        return {
          run: () =>
            new Observable<BaseEvent>((subscriber) => {
              subscriber.next({
                type: EventType.TEXT_MESSAGE_CONTENT,
                messageId: "m1",
                delta: "Found Slack Pro is $8.75/seat.",
              } as BaseEvent);
              subscriber.next({
                type: EventType.TEXT_MESSAGE_END,
                messageId: "m1",
              } as BaseEvent);
              subscriber.next({
                type: EventType.TOOL_CALL_START,
                toolCallId: "tc1",
                toolCallName: "web_search",
              } as BaseEvent);
              subscriber.next({
                type: EventType.TEXT_MESSAGE_CONTENT,
                messageId: "m2",
                delta: "Slack Pro is $8.75 and Linear is $8.",
              } as BaseEvent);
              subscriber.next({
                type: EventType.RUN_FINISHED,
                threadId: "t1",
                runId: "r1",
              } as BaseEvent);
              subscriber.complete();
            }),
        };
      }

      return {
        abortRun() {
          abortRunCalled = true;
        },
        run: () =>
          new Observable<BaseEvent>(() => {
            return () => {
              unsubscribed = true;
            };
          }),
      };
    });

    const findings: string[] = [];
    const result = await runner({
      systemPrompt: "system prompt",
      userPrompt: "compare",
      signal: new AbortController().signal,
      onFinding: (text) => findings.push(text),
    });

    expect(result).toBe("Slack Pro is $8.75 and Linear is $8.");
    expect(findings).toEqual(["Found Slack Pro is $8.75/seat."]);

    // Second run: verify abort triggers RxJS unsubscribe + abortRun.
    const abort2 = new AbortController();
    const pending = runner({
      systemPrompt: "system prompt",
      userPrompt: "long task",
      signal: abort2.signal,
      onFinding: () => {},
    });
    abort2.abort("barge-in");

    await expect(pending).rejects.toThrow("Delegation aborted");
    expect(createdCount).toBe(2);
    expect(unsubscribed).toBe(true);
    expect(abortRunCalled).toBe(true);
  });

  test("executes .use() HeadlessToolsMiddleware via runAgent and returns tool result to model", async () => {
    let segmentCalls = 0;
    let capturedThreadId: string | undefined;
    let capturedToolResult: string | undefined;
    const seenTools: string[] = [];

    class ToolTestAgent extends AbstractAgent {
      run(input: RunAgentInput): Observable<BaseEvent> {
        segmentCalls += 1;
        capturedThreadId = input.threadId;
        const toolResultMsg = input.messages.find(
          (m) => m.role === "tool" && m.toolCallId === "tc-pricing",
        );

        return new Observable<BaseEvent>((subscriber) => {
          subscriber.next({
            type: EventType.RUN_STARTED,
            threadId: input.threadId,
            runId: input.runId,
          } as BaseEvent);

          if (!toolResultMsg) {
            expect(input.tools.some((t) => t.name === "lookup_pricing")).toBe(
              true,
            );
            subscriber.next({
              type: EventType.TOOL_CALL_START,
              toolCallId: "tc-pricing",
              toolCallName: "lookup_pricing",
              parentMessageId: "assistant-1",
            } as BaseEvent);
            subscriber.next({
              type: EventType.TOOL_CALL_ARGS,
              toolCallId: "tc-pricing",
              delta: JSON.stringify({ plan: "Pro" }),
            } as BaseEvent);
            subscriber.next({
              type: EventType.TOOL_CALL_END,
              toolCallId: "tc-pricing",
            } as BaseEvent);
            subscriber.next({
              type: EventType.RUN_FINISHED,
              threadId: input.threadId,
              runId: input.runId,
            } as BaseEvent);
            subscriber.complete();
            return;
          }

          capturedToolResult =
            typeof toolResultMsg.content === "string"
              ? toolResultMsg.content
              : JSON.stringify(toolResultMsg.content);

          subscriber.next({
            type: EventType.TEXT_MESSAGE_START,
            messageId: "assistant-2",
            role: "assistant",
          } as BaseEvent);
          subscriber.next({
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: "assistant-2",
            delta: "Pro is $8.75 per seat.",
          } as BaseEvent);
          subscriber.next({
            type: EventType.TEXT_MESSAGE_END,
            messageId: "assistant-2",
          } as BaseEvent);
          subscriber.next({
            type: EventType.RUN_FINISHED,
            threadId: input.threadId,
            runId: input.runId,
          } as BaseEvent);
          subscriber.complete();
        });
      }
    }

    const pricingTool: HeadlessTool = {
      definition: {
        name: "lookup_pricing",
        description: "Look up plan pricing.",
        parameters: {
          type: "object",
          properties: { plan: { type: "string" } },
          required: ["plan"],
        },
      },
      execute: async (args) => {
        const record =
          args !== null && typeof args === "object"
            ? (args as { plan?: unknown })
            : undefined;
        const plan = typeof record?.plan === "string" ? record.plan : "Unknown";
        return `${plan}: $8.75/seat`;
      },
    };

    const runner = createPiVoiceBrainRunner(() => {
      const agent = new ToolTestAgent();
      agent.use(new HeadlessToolsMiddleware([pricingTool]));
      return {
        agent,
        threadId: "thread-tool-1",
        tools: [pricingTool.definition],
      };
    });

    const findings: string[] = [];
    const answer = await runner({
      systemPrompt: "voice system prompt",
      userPrompt: "How much is the Pro plan?",
      signal: new AbortController().signal,
      onFinding: (text) => findings.push(text),
      onToolStart: (toolName) => seenTools.push(toolName),
    });

    expect(segmentCalls).toBe(2);
    expect(capturedThreadId).toBe("thread-tool-1");
    expect(seenTools).toEqual(["lookup_pricing"]);
    expect(capturedToolResult).toContain("$8.75/seat");
    expect(answer).toBe("Pro is $8.75 per seat.");
  });
});

describe("LiveSidebandSession", () => {
  test("S1 (Think-and-Talk): coalesces transcript, sends zero t=0 commentary, throttles PARTIAL, splits final <= 1600 chars", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    let clock = 10_000;
    let resolveBrain!: (value: string) => void;
    let capturedInput: VoiceBrainInput | undefined;

    const session = new LiveSidebandSession({
      ownerUserId: "user-1",
      sessionId: "sess_s1_123",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas", agentTitle: "Researcher" },
      wsBaseUrl: server.url,
      midFlightThrottleMs: 4_000,
      now: () => clock,
      brainRunner: (input) => {
        capturedInput = input;
        return new Promise<string>((resolve) => {
          resolveBrain = resolve;
        });
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);

    expect(server.paths[0]).toBe("/v1/live/sessions/sess_s1_123/attach");
    expect(server.headers[0]?.authorization).toBe("Bearer sk-live-secret");

    const events: LiveSidebandEvent[] = [];
    const unsub = session.subscribe((ev) => events.push(ev));
    expect(unsub).not.toBeNull();
    expect(events).toEqual([{ kind: "state", state: "LISTENING" }]);

    // Send coalesced transcript deltas.
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "Compare Slack ",
    });
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "and Linear pricing.",
    });
    server.sendTo(ws, {
      type: "session.output_transcript.delta",
      delta: "On it, checking now.",
    });

    // Trigger delegation.
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-s1" },
    });

    await waitForCondition(
      () => capturedInput !== undefined,
      2_000,
      "brain start",
    );

    // t = 0s: ZERO backend commentary appended.
    expect(server.received).toHaveLength(0);
    expect(capturedInput!.systemPrompt).toContain('"Atlas"');
    expect(capturedInput!.userPrompt).toContain("<recent_transcript>");
    expect(capturedInput!.userPrompt).toContain(
      "Compare Slack and Linear pricing.",
    );

    // Mid-flight finding #1 -> emitted immediately (first finding).
    capturedInput!.onFinding("Found Slack Pro is $8.75/seat.");
    await server.waitForReceived((msgs) => msgs.length === 1);
    expect(server.received[0]).toEqual({
      type: "session.commentary.append",
      delegation_id: "del-s1",
      content: "Found Slack Pro is $8.75/seat.",
    });

    // Mid-flight finding #2 within 4s throttle -> suppressed on WS.
    clock += 1_500;
    capturedInput!.onFinding("Linear Standard is $8/seat.");
    await new Promise((r) => setTimeout(r, 30));
    expect(server.received).toHaveLength(1);

    // Mid-flight finding #3 after 4s throttle -> emitted.
    clock += 3_000;
    capturedInput!.onFinding("Checking enterprise tiers now.");
    await server.waitForReceived((msgs) => msgs.length === 2);
    expect(server.received[1]?.content).toBe("Checking enterprise tiers now.");

    // Final synthesis > 1600 chars: dispatched immediately (never throttled) and split at sentence boundaries.
    const sentence =
      "Slack Pro costs eight seventy-five per user monthly while Linear Standard costs eight dollars. ";
    const longFinal = sentence.repeat(24).trim();
    expect(longFinal.length).toBeGreaterThan(MAX_COMMENTARY_CHARS);
    const expectedChunks = splitCommentaryChunks(
      longFinal,
      MAX_COMMENTARY_CHARS,
    );
    expect(expectedChunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of expectedChunks) {
      expect(chunk.length).toBeLessThanOrEqual(MAX_COMMENTARY_CHARS);
    }

    clock += 100; // Well within 4s throttle — final synthesis must NOT be throttled.
    resolveBrain(longFinal);

    await server.waitForReceived(
      (msgs) => msgs.length === 2 + expectedChunks.length,
    );
    const finalMsgs = server.received.slice(2);
    expect(finalMsgs.map((m) => m.content)).toEqual(expectedChunks);
    for (const msg of finalMsgs) {
      expect(msg.delegation_id).toBe("del-s1");
      expect(msg.content!.length).toBeLessThanOrEqual(MAX_COMMENTARY_CHARS);
    }

    await waitForCondition(
      () => session.currentState === "LISTENING",
      2_000,
      "return to LISTENING",
    );

    const states = events
      .filter(
        (e): e is Extract<LiveSidebandEvent, { kind: "state" }> =>
          e.kind === "state",
      )
      .map((e) => e.state);
    expect(states).toEqual([
      "LISTENING",
      "THINKING",
      "PARTIAL",
      "PARTIAL",
      "LISTENING",
    ]);

    const commentaryEvents = events.filter(
      (e): e is Extract<LiveSidebandEvent, { kind: "commentary" }> =>
        e.kind === "commentary",
    );
    expect(commentaryEvents.map((e) => e.final)).toEqual([false, false, true]);
  });

  test("S2 (Barge-In & Steer): aborts gen 1, drops stale writes, carries partialFindings to gen 2, and respects speech_started Option A", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    const inputs: VoiceBrainInput[] = [];
    const resolvers: Array<(v: string) => void> = [];
    const rejecters: Array<(err: Error) => void> = [];

    const session = new LiveSidebandSession({
      ownerUserId: "user-1",
      sessionId: "sess_s2",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      midFlightThrottleMs: 10,
      brainRunner: (input) => {
        inputs.push(input);
        return new Promise<string>((resolve, reject) => {
          resolvers.push(resolve);
          rejecters.push(reject);
        });
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);

    const events: LiveSidebandEvent[] = [];
    session.subscribe((ev) => events.push(ev));

    // Generation 1 starts.
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "Compare all project trackers.",
    });
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-1" },
    });
    await waitForCondition(() => inputs.length === 1, 2_000, "gen 1 start");

    inputs[0]!.onFinding("Found Jira is $8.15/seat and Linear is $8/seat.");
    await server.waitForReceived((msgs) => msgs.length === 1);

    // speech_started (Option A): transitions UI to INTERRUPTED without cancelling Pi yet.
    server.sendTo(ws, { type: "input_audio_buffer.speech_started" });
    await waitForCondition(
      () => session.currentState === "INTERRUPTED",
      2_000,
      "speech_started INTERRUPTED",
    );
    expect(inputs[0]!.signal.aborted).toBe(false);

    // User steers -> new delegation.created (Generation 2).
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "Skip Jira, only compare Linear and Asana.",
    });
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-2" },
    });
    await waitForCondition(() => inputs.length === 2, 2_000, "gen 2 start");

    // Gen 1 signal is aborted, and Gen 2 receives Gen 1's partialFindings.
    expect(inputs[0]!.signal.aborted).toBe(true);
    expect(inputs[1]!.userPrompt).toContain("<prior_partial_findings>");
    expect(inputs[1]!.userPrompt).toContain(
      "Found Jira is $8.15/seat and Linear is $8/seat.",
    );

    // Stale mid-flight, stale final, and stale error from Gen 1 must all be dropped.
    inputs[0]!.onFinding("STALE finding from gen 1");
    resolvers[0]!("STALE final from gen 1");
    rejecters[0]!(new Error("STALE error from gen 1"));
    await new Promise((r) => setTimeout(r, 30));
    expect(server.received).toHaveLength(1);

    // Gen 2 completes steered answer cleanly.
    resolvers[1]!("Linear is $8/seat and Asana Starter is $10.99/seat.");
    await server.waitForReceived((msgs) => msgs.length === 2);

    expect(server.received[1]).toEqual({
      type: "session.commentary.append",
      delegation_id: "del-2",
      content: "Linear is $8/seat and Asana Starter is $10.99/seat.",
    });
    await waitForCondition(
      () => session.currentState === "LISTENING",
      2_000,
      "gen 2 LISTENING",
    );
  });

  test("session.delegation.cancelled aborts active run and drops stale writes without starting a second run", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    let runs = 0;
    let activeInput!: VoiceBrainInput;
    let resolveRun!: (v: string) => void;

    const session = new LiveSidebandSession({
      ownerUserId: "user-1",
      sessionId: "sess_cancel",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner: (input) => {
        runs += 1;
        activeInput = input;
        return new Promise<string>((resolve) => {
          resolveRun = resolve;
        });
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);

    const events: LiveSidebandEvent[] = [];
    session.subscribe((ev) => events.push(ev));

    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-cancel" },
    });
    await waitForCondition(() => runs === 1, 2_000, "run start");

    server.sendTo(ws, {
      type: "session.delegation.cancelled",
      delegation: { id: "del-cancel" },
    });

    await waitForCondition(() => activeInput.signal.aborted, 2_000, "abort");
    activeInput.onFinding("stale after cancel");
    resolveRun("stale final after cancel");
    await new Promise((r) => setTimeout(r, 30));

    expect(runs).toBe(1);
    expect(server.received).toHaveLength(0);
    expect(session.currentState).toBe("LISTENING");

    const states = events
      .filter(
        (e): e is Extract<LiveSidebandEvent, { kind: "state" }> =>
          e.kind === "state",
      )
      .map((e) => e.state);
    expect(states).toEqual([
      "LISTENING",
      "THINKING",
      "INTERRUPTED",
      "LISTENING",
    ]);
  });

  test("RUN_ERROR emits fenced plain-English commentary + ERROR state without leaking internal details", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    const session = new LiveSidebandSession({
      ownerUserId: "user-1",
      sessionId: "sess_err",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner: async () => {
        throw new Error("SECRET_UPSTREAM_STACK_TRACE_XYZ");
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);

    const events: LiveSidebandEvent[] = [];
    session.subscribe((ev) => events.push(ev));

    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-err" },
    });

    await server.waitForReceived((msgs) => msgs.length === 1);
    expect(server.received[0]).toEqual({
      type: "session.commentary.append",
      delegation_id: "del-err",
      content: "I hit a snag working on that. Want me to try again?",
    });

    await waitForCondition(
      () => session.currentState === "ERROR",
      2_000,
      "ERROR state",
    );
    const errorEvent = events.find(
      (e) => e.kind === "state" && e.state === "ERROR",
    );
    expect(errorEvent).toBeDefined();
    expect(JSON.stringify(errorEvent)).not.toContain(
      "SECRET_UPSTREAM_STACK_TRACE_XYZ",
    );
  });

  test("abnormal WS close (1006) reconnects and flushes buffered final synthesis while respecting generation fence", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    let resolveBrain!: (v: string) => void;
    let brainStarted = false;

    const session = new LiveSidebandSession({
      ownerUserId: "user-1",
      sessionId: "sess_reconnect",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      reconnectDelaysMs: [40, 80],
      brainRunner: () => {
        brainStarted = true;
        return new Promise<string>((resolve) => {
          resolveBrain = resolve;
        });
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws1 = await server.waitForSocket(0);

    server.sendTo(ws1, {
      type: "session.delegation.created",
      delegation: { id: "del-rc" },
    });
    await waitForCondition(() => brainStarted, 2_000, "brain started");

    // Simulate abnormal 1006 disconnect before brain finishes.
    ws1.terminate();
    await new Promise((r) => setTimeout(r, 15));

    // Brain finishes while WS is down -> final synthesis is buffered in outbox.
    resolveBrain("Buffered final synthesis delivered after reconnect.");

    // Wait for reconnect socket (#1) and flushed commentary.
    await server.waitForSocket(1, 2_000);
    await server.waitForReceived((msgs) => msgs.length === 1, 2_000);

    expect(server.received[0]).toEqual({
      type: "session.commentary.append",
      delegation_id: "del-rc",
      content: "Buffered final synthesis delivered after reconnect.",
    });
    expect(session.isClosed).toBe(false);
  });

  test("exhausted reconnects and TTL expiry emit terminal ERROR and remove registry entry", async () => {
    // 1. Exhausted reconnects
    const server1 = await createMockSidebandServer();
    cleanupFns.push(() => server1.close());

    const registry = new LiveSidebandRegistry();
    const events1: LiveSidebandEvent[] = [];

    const session1 = new LiveSidebandSession({
      ownerUserId: "user-1",
      sessionId: "sess_exhaust",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server1.url,
      reconnectDelaysMs: [20, 20],
      brainRunner: async () => "ok",
    });
    cleanupFns.push(() => session1.close());

    await session1.attach();
    const callId1 = registry.register(session1);
    const sub1 = registry.subscribe(callId1, "user-1", (ev) =>
      events1.push(ev),
    );
    expect(sub1.ok).toBe(true);

    // Shut down the server completely so both reconnect attempts fail.
    await server1.close();

    await waitForCondition(
      () => session1.isClosed,
      2_000,
      "exhausted teardown",
    );
    expect(registry.size).toBe(0);
    expect(events1[events1.length - 1]).toEqual({
      kind: "state",
      state: "ERROR",
      message: "Lost connection to the voice service.",
      terminal: true,
    });

    // 2. Hard TTL expiry
    const server2 = await createMockSidebandServer();
    cleanupFns.push(() => server2.close());

    const events2: LiveSidebandEvent[] = [];
    const session2 = new LiveSidebandSession({
      ownerUserId: "user-2",
      sessionId: "sess_ttl",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server2.url,
      ttlMs: 60,
      brainRunner: async () => "ok",
    });
    cleanupFns.push(() => session2.close());

    await session2.attach();
    const callId2 = registry.register(session2);
    registry.subscribe(callId2, "user-2", (ev) => events2.push(ev));

    await waitForCondition(() => session2.isClosed, 2_000, "TTL teardown");
    expect(registry.size).toBe(0);
    expect(events2[events2.length - 1]).toEqual({
      kind: "state",
      state: "ERROR",
      message: "Voice call reached the maximum session duration.",
      terminal: true,
    });
  });
});

describe("LiveSidebandRegistry", () => {
  test("enforces per-user cap (max 1 replaces prior), in-flight slot reservation, owner isolation, and max 4 listeners", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    const registry = new LiveSidebandRegistry(2);
    cleanupFns.push(() => registry.closeAll());

    // Synchronous in-flight slot reservation.
    expect(registry.reserveUser("user-a")).toBe(true);
    expect(registry.reserveUser("user-a")).toBe(false);
    expect(registry.isUserInFlight("user-a")).toBe(true);
    registry.releaseUser("user-a");
    expect(registry.reserveUser("user-a")).toBe(true);
    registry.releaseUser("user-a");

    const makeSession = async (ownerUserId: string, sessionId: string) => {
      const s = new LiveSidebandSession({
        ownerUserId,
        sessionId,
        apiKey: "sk-live-secret",
        profile: { agentName: "Atlas" },
        wsBaseUrl: server.url,
        brainRunner: async () => "ok",
      });
      await s.attach();
      return s;
    };

    const s1 = await makeSession("user-a", "sess-1");
    const callId1 = registry.register(s1);
    expect(registry.size).toBe(1);

    // Owner isolation on subscribe & close.
    expect(registry.subscribe(callId1, "user-b", () => {})).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(registry.close(callId1, "user-b")).toBe(false);
    expect(registry.size).toBe(1);

    // Max 4 SSE listeners per callId + immediate state snapshot.
    const snapshots: LiveSidebandEvent[][] = [];
    const unsubs: Array<() => void> = [];
    for (let i = 0; i < 4; i += 1) {
      const received: LiveSidebandEvent[] = [];
      snapshots.push(received);
      const res = registry.subscribe(callId1, "user-a", (ev) =>
        received.push(ev),
      );
      expect(res.ok).toBe(true);
      if (res.ok) unsubs.push(res.unsubscribe);
      expect(received).toEqual([{ kind: "state", state: "LISTENING" }]);
    }
    expect(registry.subscribe(callId1, "user-a", () => {})).toEqual({
      ok: false,
      reason: "too_many_listeners",
    });
    // Unsubscribing frees a slot.
    unsubs[0]!();
    const res5 = registry.subscribe(callId1, "user-a", () => {});
    expect(res5.ok).toBe(true);

    // Replacing user-a's active session cleanly closes prior session.
    const s2 = await makeSession("user-a", "sess-2");
    const callId2 = registry.register(s2);
    expect(callId2).not.toBe(callId1);
    expect(s1.isClosed).toBe(true);
    expect(registry.size).toBe(1);

    // Global cap enforcement (cap = 2).
    const s3 = await makeSession("user-b", "sess-3");
    registry.register(s3);
    expect(registry.size).toBe(2);

    const s4 = await makeSession("user-c", "sess-4");
    expect(() => registry.register(s4)).toThrow("at capacity");
    s4.close();

    // Owner-scoped close succeeds.
    expect(registry.close(callId2, "user-a")).toBe(true);
    expect(s2.isClosed).toBe(true);
    expect(registry.size).toBe(1);
  });
});

describe("VL-5: full Bot prepared run, tool progress, and structured voice trace logs", () => {
  test("async prepared run passes shared threadId, prior chat history, voice system prompt, tools, tool progress, and persists only when not aborted", async () => {
    const capturedInputs: Array<{
      threadId: string;
      roles: string[];
      toolNames: string[];
    }> = [];
    const persisted: string[] = [];
    const toolStarts: string[] = [];
    const findings: string[] = [];

    const runner = createPiVoiceBrainRunner(async ({ spokenUserText }) => {
      expect(spokenUserText).toBe("Check my calendar");
      return {
        threadId: "thread-shared-123",
        priorMessages: [
          { id: "chat-1", role: "user", content: "Earlier chat question" },
          { id: "chat-2", role: "assistant", content: "Earlier chat answer" },
        ],
        tools: [
          {
            name: "browser_open",
            description: "Open a URL",
            parameters: { type: "object", properties: {} },
          },
        ],
        onComplete: async (finalText) => {
          persisted.push(finalText);
          return true;
        },
        agent: {
          run: (runInput) => {
            capturedInputs.push({
              threadId: runInput.threadId,
              roles: runInput.messages.map((m) => m.role),
              toolNames: runInput.tools.map((t) => t.name),
            });
            return new Observable<BaseEvent>((subscriber) => {
              subscriber.next({
                type: EventType.TOOL_CALL_START,
                toolCallId: "tc-cal",
                toolCallName: "google_calendar_list",
              } as BaseEvent);
              subscriber.next({
                type: EventType.TEXT_MESSAGE_CONTENT,
                messageId: "m-final",
                delta: "You have two meetings today.",
              } as BaseEvent);
              subscriber.next({
                type: EventType.RUN_FINISHED,
                threadId: runInput.threadId,
                runId: runInput.runId,
              } as BaseEvent);
              subscriber.complete();
            });
          },
        },
      };
    });

    const answer = await runner({
      systemPrompt: "Voice brain framing prompt",
      userPrompt: "<latest_user_turn>Check my calendar</latest_user_turn>",
      spokenUserText: "Check my calendar",
      signal: new AbortController().signal,
      onFinding: (text) => findings.push(text),
      onToolStart: (name) => toolStarts.push(name),
    });

    expect(answer).toBe("You have two meetings today.");
    expect(capturedInputs).toEqual([
      {
        threadId: "thread-shared-123",
        roles: ["system", "user", "assistant", "user"],
        toolNames: ["browser_open"],
      },
    ]);
    expect(toolStarts).toEqual(["google_calendar_list"]);
    expect(findings).toEqual(["Using google calendar list…"]);
    expect(persisted).toEqual(["You have two meetings today."]);

    // Verify aborted runs never invoke onComplete persistence.
    let abortCompleteCalled = false;
    const abortRunner = createPiVoiceBrainRunner(async () => ({
      threadId: "thread-shared-123",
      onComplete: () => {
        abortCompleteCalled = true;
        return true;
      },
      agent: {
        run: () => new Observable<BaseEvent>(() => {}),
      },
    }));
    const abort = new AbortController();
    const pending = abortRunner({
      systemPrompt: "Voice brain framing prompt",
      userPrompt: "slow task",
      spokenUserText: "slow task",
      signal: abort.signal,
      onFinding: () => {},
    });
    abort.abort("barge-in");
    await expect(pending).rejects.toThrow("Delegation aborted");
    expect(abortCompleteCalled).toBe(false);
  });

  test("passes every tool call that ran to a result, with untruncated args, to onComplete in order", async () => {
    const longArgs = JSON.stringify({
      title: "Pipeline",
      rows: Array.from({ length: 80 }, (_, index) => ({
        deal: `Deal number ${index}`,
      })),
    });
    expect(longArgs.length).toBeGreaterThan(1_000);
    const completed: Array<{ text: string; calls: unknown[] }> = [];

    const runner = createPiVoiceBrainRunner(async () => ({
      threadId: "thread-shared-123",
      onComplete: (finalText, toolCalls) => {
        completed.push({ text: finalText, calls: toolCalls });
        return true;
      },
      agent: {
        run: (runInput) =>
          new Observable<BaseEvent>((subscriber) => {
            const emit = (event: Record<string, unknown>) =>
              subscriber.next(event as unknown as BaseEvent);
            // A gallery call, its args streamed in two chunks.
            emit({
              type: EventType.TOOL_CALL_START,
              toolCallId: "tc-table",
              toolCallName: "showTable",
            });
            emit({
              type: EventType.TOOL_CALL_ARGS,
              toolCallId: "tc-table",
              delta: longArgs.slice(0, 600),
            });
            emit({
              type: EventType.TOOL_CALL_ARGS,
              toolCallId: "tc-table",
              delta: longArgs.slice(600),
            });
            emit({ type: EventType.TOOL_CALL_END, toolCallId: "tc-table" });
            emit({
              type: EventType.TOOL_CALL_RESULT,
              messageId: "r-1",
              toolCallId: "tc-table",
              content: "The sortable table is saved.",
            });
            // A call with no result never reaches the thread: it would be unanswerable history.
            emit({
              type: EventType.TOOL_CALL_START,
              toolCallId: "tc-dangling",
              toolCallName: "web_search",
            });
            // A call with no id cannot be paired with a result, so it is not captured either.
            emit({
              type: EventType.TOOL_CALL_START,
              toolCallName: "web_fetch",
            });
            emit({
              type: EventType.TOOL_CALL_START,
              toolCallId: "tc-metrics",
              toolCallName: "showMetrics",
            });
            emit({
              type: EventType.TOOL_CALL_RESULT,
              messageId: "r-2",
              toolCallId: "tc-metrics",
              content: "The figures are saved.",
            });
            emit({
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId: "m-final",
              delta: "Here is the pipeline.",
            });
            emit({
              type: EventType.RUN_FINISHED,
              threadId: runInput.threadId,
              runId: runInput.runId,
            });
            subscriber.complete();
          }),
      },
    }));

    const answer = await runner({
      systemPrompt: "Voice brain framing prompt",
      userPrompt: "Show me the pipeline",
      spokenUserText: "Show me the pipeline",
      signal: new AbortController().signal,
      onFinding: () => {},
    });

    expect(answer).toBe("Here is the pipeline.");
    expect(completed).toEqual([
      {
        text: "Here is the pipeline.",
        calls: [
          {
            toolCallId: "tc-table",
            toolCallName: "showTable",
            argsJson: longArgs,
            result: "The sortable table is saved.",
          },
          {
            toolCallId: "tc-metrics",
            toolCallName: "showMetrics",
            argsJson: "",
            result: "The figures are saved.",
          },
        ],
      },
    ]);
  });

  test("session teardown disposes the brain runner's per-call state exactly once", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());
    let disposed = 0;
    const brainRunner = createPiVoiceBrainRunner(
      () => ({ agent: { run: () => new Observable<BaseEvent>(() => {}) } }),
      {
        dispose: () => {
          disposed += 1;
        },
      },
    );
    const session = new LiveSidebandSession({
      ownerUserId: "user-1",
      sessionId: "sess_dispose_1",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner,
    });
    cleanupFns.push(() => session.close());
    await session.attach();
    await server.waitForSocket(0);

    expect(disposed).toBe(0);
    session.close();
    session.close();
    expect(disposed).toBe(1);
  });

  test("emits structured JSON voice trace logs with zero secrets, sessionId, or noisy transcript deltas", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    const capturedLogs: string[] = [];
    const originalInfo = console.info;
    console.info = (...args: unknown[]) => {
      capturedLogs.push(args.map(String).join(" "));
    };
    cleanupFns.push(() => {
      console.info = originalInfo;
    });

    let clock = 50_000;
    const session = new LiveSidebandSession({
      callId: "call-trace-1",
      ownerUserId: "user-1",
      sessionId: "sess_secret_must_never_log",
      apiKey: "sk-live-secret-must-never-log",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      now: () => clock,
      brainRunner: async (input) => {
        input.onToolStart?.("web_search");
        clock += 250;
        if (input.userPrompt.includes("boom")) {
          throw new Error("Upstream failed with Bearer sk-secret-token-123456");
        }
        return "Done.";
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);

    // Send noisy transcript delta (must NOT emit live-voice-ws-event)
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "Check weather",
    });
    // Send delegation created
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-trace-1", transcript: "Check weather" },
    });
    await server.waitForReceived((msgs) => msgs.length >= 1);

    // Trigger an error delegation to verify error trace sanitization
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "boom",
    });
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-trace-2", transcript: "boom" },
    });
    await server.waitForReceived((msgs) => msgs.length >= 2);

    const parsed = capturedLogs
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((entry): entry is Record<string, unknown> => entry !== null);

    // Verify no secrets or sessionId leaked in any log line
    const joined = capturedLogs.join("\n");
    expect(joined).not.toContain("sess_secret_must_never_log");
    expect(joined).not.toContain("sk-live-secret-must-never-log");
    expect(joined).not.toContain("sk-secret-token-123456");
    expect(joined).not.toContain("session.input_transcript.delta");

    expect(parsed).toContainEqual({
      type: "live-voice-attached",
      callId: "call-trace-1",
    });
    expect(parsed).toContainEqual({
      type: "live-voice-ws-event",
      callId: "call-trace-1",
      eventType: "session.delegation.created",
    });
    expect(parsed).toContainEqual({
      type: "live-voice-delegation-start",
      callId: "call-trace-1",
      delegationId: "del-trace-1",
      generation: 1,
    });
    expect(parsed).toContainEqual({
      type: "live-voice-tool-start",
      callId: "call-trace-1",
      delegationId: "del-trace-1",
      generation: 1,
      toolName: "web_search",
    });
    expect(parsed).toContainEqual({
      type: "live-voice-delegation-done",
      callId: "call-trace-1",
      delegationId: "del-trace-1",
      generation: 1,
      durationMs: 250,
      aborted: false,
    });
    const errorLog = parsed.find(
      (entry) => entry.type === "live-voice-delegation-error",
    );
    expect(errorLog).toBeDefined();
    expect(errorLog?.callId).toBe("call-trace-1");
    expect(errorLog?.delegationId).toBe("del-trace-2");
    expect(errorLog?.message).toBe("Upstream failed with Bearer [REDACTED]");
  });
});

describe("LiveSidebandSession tool events, generation fence, and transcript replay", () => {
  test("emits tool SSE events during brain delegation", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    const session = new LiveSidebandSession({
      callId: "call-tool-1",
      ownerUserId: "user-1",
      sessionId: "sess_tool_1",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner: async (input) => {
        input.onToolStart?.("web_search");
        return "Here is what I found.";
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);

    const events: LiveSidebandEvent[] = [];
    session.subscribe((ev) => events.push(ev));

    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-tool-1", transcript: "Search the latest status" },
    });
    await server.waitForReceived((msgs) => msgs.length >= 1);

    expect(events).toContainEqual({
      kind: "tool",
      toolName: "web_search",
      delegationId: "del-tool-1",
    });
  });

  test("generation fence drops stale onToolStart from a superseded S2 turn", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    const inputs: VoiceBrainInput[] = [];
    const resolvers: Array<(v: string) => void> = [];

    const session = new LiveSidebandSession({
      callId: "call-fence-1",
      ownerUserId: "user-1",
      sessionId: "sess_fence_1",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner: (input) => {
        inputs.push(input);
        return new Promise<string>((resolve) => {
          resolvers.push(resolve);
        });
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);

    const events: LiveSidebandEvent[] = [];
    session.subscribe((ev) => events.push(ev));

    // Gen 1 starts.
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-g1" },
    });
    await waitForCondition(() => inputs.length === 1, 2_000, "gen 1");

    // Gen 2 supersedes Gen 1.
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-g2" },
    });
    await waitForCondition(() => inputs.length === 2, 2_000, "gen 2");

    // Stale Gen 1 tool events must be dropped.
    inputs[0]!.onToolStart?.("stale_tool");

    // Gen 2 tool events must be delivered.
    inputs[1]!.onToolStart?.("web_search");
    resolvers[1]!("Updated answer.");

    await server.waitForReceived((msgs) => msgs.length >= 1);

    const toolEvents = events.filter(
      (e): e is Extract<LiveSidebandEvent, { kind: "tool" }> =>
        e.kind === "tool",
    );
    expect(toolEvents).toEqual([
      { kind: "tool", toolName: "web_search", delegationId: "del-g2" },
    ]);
  });

  test("emits user and assistant transcript deltas over SSE, flushes on role change and delegation, and replays on subscribe()", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    const capturedLogs: string[] = [];
    const origInfo = console.info;
    console.info = (...args: unknown[]) => {
      capturedLogs.push(args.map(String).join(" "));
    };
    cleanupFns.push(() => {
      console.info = origInfo;
    });

    const session = new LiveSidebandSession({
      callId: "call-transcript-1",
      ownerUserId: "user-1",
      sessionId: "sess_transcript_1",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner: async () => "Done.",
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);

    const events: LiveSidebandEvent[] = [];
    session.subscribe((ev) => events.push(ev));

    // Rapid user deltas within 120ms throttle window: first emits immediately,
    // second is coalesced and flushed when role switches to assistant.
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "Sketch a ",
    });
    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "SECRET_USER_PLAN",
    });
    // Role change flushes buffered user delta immediately, then emits assistant turn.
    server.sendTo(ws, {
      type: "session.output_transcript.delta",
      delta: "Sure, drawing ",
    });
    server.sendTo(ws, {
      type: "session.output_transcript.delta",
      delta: "SECRET_BOT_REPLY now.",
    });
    // Delegation flushes buffered assistant delta before THINKING state.
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-tr-1" },
    });

    await waitForCondition(
      () =>
        events.some(
          (e) =>
            e.kind === "transcript" &&
            e.entry.role === "assistant" &&
            e.entry.text === "Sure, drawing SECRET_BOT_REPLY now.",
        ),
      2_000,
      "flushed assistant transcript",
    );

    const transcriptEvents = events.filter(
      (e): e is Extract<LiveSidebandEvent, { kind: "transcript" }> =>
        e.kind === "transcript",
    );
    expect(transcriptEvents).toContainEqual({
      kind: "transcript",
      entry: { seq: 1, role: "user", text: "Sketch a SECRET_USER_PLAN" },
    });
    expect(transcriptEvents).toContainEqual({
      kind: "transcript",
      entry: {
        seq: 2,
        role: "assistant",
        text: "Sure, drawing SECRET_BOT_REPLY now.",
      },
    });

    // Reconnecting subscriber receives state + full transcript snapshot.
    const replayed: LiveSidebandEvent[] = [];
    session.subscribe((ev) => replayed.push(ev));
    const replayedTranscripts = replayed.filter(
      (e): e is Extract<LiveSidebandEvent, { kind: "transcript" }> =>
        e.kind === "transcript",
    );
    expect(replayedTranscripts).toEqual([
      {
        kind: "transcript",
        entry: { seq: 1, role: "user", text: "Sketch a SECRET_USER_PLAN" },
      },
      {
        kind: "transcript",
        entry: {
          seq: 2,
          role: "assistant",
          text: "Sure, drawing SECRET_BOT_REPLY now.",
        },
      },
    ]);

    // Raw transcript text must never be logged in emitVoiceTrace.
    const joinedLogs = capturedLogs.join("\n");
    expect(joinedLogs).not.toContain("SECRET_USER_PLAN");
    expect(joinedLogs).not.toContain("SECRET_BOT_REPLY");
  });
});

describe("live chat streaming SSE events", () => {
  test("createPiVoiceBrainRunner forwards visible text and reasoning deltas to their hooks", async () => {
    const runner = createPiVoiceBrainRunner(() => ({
      run: () =>
        new Observable<BaseEvent>((subscriber) => {
          subscriber.next({
            type: EventType.REASONING_MESSAGE_CONTENT,
            messageId: "r1",
            delta: "Weighing sources",
          } as BaseEvent);
          subscriber.next({
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: "m1",
            delta: "Slack Pro ",
          } as BaseEvent);
          subscriber.next({
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: "m1",
            delta: "is $8.75.",
          } as BaseEvent);
          subscriber.next({
            type: EventType.RUN_FINISHED,
            threadId: "t1",
            runId: "r1",
          } as BaseEvent);
          subscriber.complete();
        }),
    }));

    const textDeltas: string[] = [];
    const thinkingDeltas: string[] = [];
    const finalText = await runner({
      systemPrompt: "system",
      userPrompt: "user",
      signal: new AbortController().signal,
      onFinding: () => {},
      onTextDelta: (delta) => textDeltas.push(delta),
      onThinkingDelta: (delta) => thinkingDeltas.push(delta),
    });

    expect(finalText).toBe("Slack Pro is $8.75.");
    expect(textDeltas).toEqual(["Slack Pro ", "is $8.75."]);
    expect(thinkingDeltas).toEqual(["Weighing sources"]);
  });

  test("emits delegation_start, one thinking marker per burst, brain_delta, tool_end, and delegation_done in order", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    const session = new LiveSidebandSession({
      callId: "call-stream-1",
      ownerUserId: "user-1",
      sessionId: "sess_stream_1",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner: async (input) => {
        input.onThinkingDelta?.("let me think");
        input.onThinkingDelta?.(" harder");
        input.onToolStart?.("web_search");
        input.onToolEnd?.({ toolName: "web_search", durationMs: 5 });
        input.onThinkingDelta?.("reading results");
        input.onTextDelta?.("Slack Pro ");
        input.onTextDelta?.("is $8.75.");
        return "Slack Pro is $8.75.";
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);
    const events: LiveSidebandEvent[] = [];
    session.subscribe((ev) => events.push(ev));

    server.sendTo(ws, {
      type: "session.input_transcript.delta",
      delta: "Compare Slack pricing",
    });
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-stream-1" },
    });
    await waitForCondition(
      () => events.some((e) => e.kind === "delegation_done"),
      2_000,
      "delegation_done",
    );

    const streamed = events.filter(
      (e) =>
        e.kind !== "state" &&
        e.kind !== "transcript" &&
        !(e.kind === "commentary" && !e.final),
    );
    expect(streamed).toEqual([
      {
        kind: "delegation_start",
        delegationId: "del-stream-1",
        userText: "Compare Slack pricing",
      },
      { kind: "thinking", delegationId: "del-stream-1" },
      { kind: "tool", toolName: "web_search", delegationId: "del-stream-1" },
      {
        kind: "tool_end",
        toolName: "web_search",
        delegationId: "del-stream-1",
      },
      { kind: "thinking", delegationId: "del-stream-1" },
      {
        kind: "brain_delta",
        delegationId: "del-stream-1",
        delta: "Slack Pro ",
      },
      { kind: "brain_delta", delegationId: "del-stream-1", delta: "is $8.75." },
      {
        kind: "commentary",
        text: "Slack Pro is $8.75.",
        final: true,
        delegationId: "del-stream-1",
      },
      {
        kind: "delegation_done",
        delegationId: "del-stream-1",
        status: "done",
      },
    ]);
  });

  test("drops streaming events from a superseded delegation and reports brain errors as delegation_done error", async () => {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());

    const inputs: VoiceBrainInput[] = [];
    const rejecters: Array<(error: Error) => void> = [];
    const session = new LiveSidebandSession({
      callId: "call-stream-2",
      ownerUserId: "user-1",
      sessionId: "sess_stream_2",
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner: (input) => {
        inputs.push(input);
        return new Promise<string>((_resolve, reject) => {
          rejecters.push(reject);
        });
      },
    });
    cleanupFns.push(() => session.close());

    await session.attach();
    const ws = await server.waitForSocket(0);
    const events: LiveSidebandEvent[] = [];
    session.subscribe((ev) => events.push(ev));

    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-old" },
    });
    await waitForCondition(() => inputs.length === 1, 2_000, "gen 1");
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-new" },
    });
    await waitForCondition(() => inputs.length === 2, 2_000, "gen 2");

    inputs[0]!.onTextDelta?.("stale words");
    inputs[0]!.onThinkingDelta?.("stale thought");
    inputs[0]!.onToolEnd?.({ toolName: "web_search", durationMs: 1 });
    inputs[1]!.onTextDelta?.("fresh words");
    rejecters[1]!(new Error("upstream failed"));

    await waitForCondition(
      () => events.some((e) => e.kind === "delegation_done"),
      2_000,
      "delegation_done",
    );

    const stale = events.filter(
      (e) => "delegationId" in e && e.delegationId === "del-old",
    );
    expect(stale).toEqual([
      { kind: "delegation_start", delegationId: "del-old", userText: "" },
    ]);
    expect(events).toContainEqual({
      kind: "brain_delta",
      delegationId: "del-new",
      delta: "fresh words",
    });
    expect(events).toContainEqual({
      kind: "delegation_done",
      delegationId: "del-new",
      status: "error",
    });
  });
});

describe("thread_persisted: live thread sync after a delegation persists", () => {
  /** A prepared run that answers `text` at once and persists through `persist`. */
  function preparedRunner(
    text: string,
    persist: (
      finalText: string,
    ) => Promise<boolean | undefined> | boolean | undefined,
  ) {
    return createPiVoiceBrainRunner(() => ({
      threadId: "thread-sync-1",
      onComplete: (finalText) => persist(finalText),
      agent: {
        run: (runInput) =>
          new Observable<BaseEvent>((subscriber) => {
            subscriber.next({
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId: "m-1",
              delta: text,
            } as BaseEvent);
            subscriber.next({
              type: EventType.TEXT_MESSAGE_END,
              messageId: "m-1",
            } as BaseEvent);
            subscriber.next({
              type: EventType.RUN_FINISHED,
              threadId: runInput.threadId,
              runId: runInput.runId,
            } as BaseEvent);
            subscriber.complete();
          }),
      },
    }));
  }

  async function startSession(
    brainRunner: ReturnType<typeof createPiVoiceBrainRunner>,
    sessionId: string,
  ) {
    const server = await createMockSidebandServer();
    cleanupFns.push(() => server.close());
    const session = new LiveSidebandSession({
      callId: `call-${sessionId}`,
      ownerUserId: "user-1",
      sessionId,
      apiKey: "sk-live-secret",
      profile: { agentName: "Atlas" },
      wsBaseUrl: server.url,
      brainRunner,
    });
    cleanupFns.push(() => session.close());
    await session.attach();
    const ws = await server.waitForSocket(0);
    const events: LiveSidebandEvent[] = [];
    session.subscribe((event) => events.push(event));
    return { server, ws, events };
  }

  test("emits thread_persisted only after onComplete resolves, and before the final commentary", async () => {
    const persisting = Promise.withResolvers<boolean | undefined>();
    let persistCalls = 0;
    const { server, ws, events } = await startSession(
      preparedRunner("Here is your pipeline table.", () => {
        persistCalls += 1;
        return persisting.promise;
      }),
      "sess_sync_ok",
    );

    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-sync-1", transcript: "Show my pipeline" },
    });
    await waitForCondition(() => persistCalls === 1, 2_000, "onComplete");
    // Still persisting: nothing tells the chat to refresh, and nothing final is spoken yet.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(events.some((e) => e.kind === "thread_persisted")).toBe(false);
    expect(
      events.some((e) => e.kind === "commentary" && e.final === true),
    ).toBe(false);
    expect(
      server.received.some((m) => m.content === "Here is your pipeline table."),
    ).toBe(false);

    persisting.resolve(true);
    await server.waitForReceived((msgs) =>
      msgs.some((m) => m.content === "Here is your pipeline table."),
    );

    const persistedAt = events.findIndex((e) => e.kind === "thread_persisted");
    const finalAt = events.findIndex(
      (e) => e.kind === "commentary" && e.final === true,
    );
    expect(events[persistedAt]).toEqual({
      kind: "thread_persisted",
      delegationId: "del-sync-1",
      generation: 1,
    });
    expect(persistedAt).toBeGreaterThanOrEqual(0);
    expect(persistedAt).toBeLessThan(finalAt);
    expect(events.filter((e) => e.kind === "thread_persisted")).toHaveLength(1);
  });

  test("does not emit thread_persisted when onComplete throws, but still speaks the answer", async () => {
    const { server, ws, events } = await startSession(
      preparedRunner("The answer anyway.", async () => {
        throw new Error("postgres down");
      }),
      "sess_sync_throw",
    );

    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-sync-throw", transcript: "Anything" },
    });
    await server.waitForReceived((msgs) =>
      msgs.some((m) => m.content === "The answer anyway."),
    );
    await waitForCondition(
      () => events.some((e) => e.kind === "delegation_done"),
      2_000,
      "delegation_done",
    );
    expect(events.some((e) => e.kind === "thread_persisted")).toBe(false);
  });

  test("does not emit thread_persisted when there was nothing to persist to", async () => {
    const { server, ws, events } = await startSession(
      preparedRunner("No thread here.", () => false),
      "sess_sync_false",
    );
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-sync-false", transcript: "Anything" },
    });
    await server.waitForReceived((msgs) =>
      msgs.some((m) => m.content === "No thread here."),
    );
    expect(events.some((e) => e.kind === "thread_persisted")).toBe(false);
  });

  test("does not emit thread_persisted for a delegation superseded while it persisted", async () => {
    const persisting = Promise.withResolvers<boolean | undefined>();
    let persistCalls = 0;
    const inputs: VoiceBrainInput[] = [];
    const persistingRunner = preparedRunner("Old answer.", () => {
      persistCalls += 1;
      return persisting.promise;
    });
    const brainRunner = (input: VoiceBrainInput) => {
      inputs.push(input);
      // The newer delegation never finishes; only the old one persists.
      if (inputs.length > 1) return new Promise<string>(() => {});
      return persistingRunner(input);
    };
    const { server, ws, events } = await startSession(
      brainRunner,
      "sess_sync_superseded",
    );

    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-old", transcript: "First" },
    });
    await waitForCondition(() => persistCalls === 1, 2_000, "onComplete");
    server.sendTo(ws, {
      type: "session.delegation.created",
      delegation: { id: "del-new", transcript: "Second" },
    });
    await waitForCondition(() => inputs.length === 2, 2_000, "gen 2");

    persisting.resolve(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events.some((e) => e.kind === "thread_persisted")).toBe(false);
    expect(server.received.some((m) => m.content === "Old answer.")).toBe(
      false,
    );
  });

  test("runner never reports onPersisted for an aborted delegation", async () => {
    const persisting = Promise.withResolvers<boolean | undefined>();
    let persistCalls = 0;
    let persistedReports = 0;
    const runner = preparedRunner("Too late.", () => {
      persistCalls += 1;
      return persisting.promise;
    });
    const abort = new AbortController();
    const pending = runner({
      systemPrompt: "Voice brain framing prompt",
      userPrompt: "anything",
      signal: abort.signal,
      onFinding: () => {},
      onPersisted: () => {
        persistedReports += 1;
      },
    });
    await waitForCondition(() => persistCalls === 1, 2_000, "onComplete");
    abort.abort("barge-in");
    await expect(pending).rejects.toThrow("Delegation aborted");
    persisting.resolve(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(persistedReports).toBe(0);
  });
});
