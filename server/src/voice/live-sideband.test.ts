import { afterEach, describe, expect, test } from "bun:test";
import { type BaseEvent, EventType } from "@ag-ui/client";
import { Observable } from "rxjs";
import { type WebSocket, WebSocketServer } from "ws";
import type {
  CallTraceEndParams,
  CallTraceStartParams,
  CommentaryTraceParams,
  DelegationSpanEndParams,
  DelegationSpanStartParams,
  DelegationTraceHandle,
  LlmGenerationParams,
  StagePresentationTraceParams,
  ToolCallTraceParams,
  TranscriptTurnParams,
  VoiceCallTracer,
} from "../telemetry/langfuse";
import { createPiVoiceBrainRunner, LiveSidebandSession } from "./live-sideband";

type RecordedTrace = {
  starts: CallTraceStartParams[];
  transcripts: TranscriptTurnParams[];
  delegations: Array<{
    start: DelegationSpanStartParams;
    generations: LlmGenerationParams[];
    tools: ToolCallTraceParams[];
    stages: StagePresentationTraceParams[];
    commentaries: CommentaryTraceParams[];
    ends: DelegationSpanEndParams[];
  }>;
  ends: CallTraceEndParams[];
};

function createRecordingTracer(): {
  tracer: VoiceCallTracer;
  recorded: RecordedTrace;
} {
  const recorded: RecordedTrace = {
    starts: [],
    transcripts: [],
    delegations: [],
    ends: [],
  };

  const tracer: VoiceCallTracer = {
    startCallTrace(params) {
      recorded.starts.push(params);
    },
    recordTranscriptTurn(params) {
      recorded.transcripts.push(params);
    },
    startDelegationSpan(params): DelegationTraceHandle {
      const bucket = {
        start: params,
        generations: [] as LlmGenerationParams[],
        tools: [] as ToolCallTraceParams[],
        stages: [] as StagePresentationTraceParams[],
        commentaries: [] as CommentaryTraceParams[],
        ends: [] as DelegationSpanEndParams[],
      };
      recorded.delegations.push(bucket);
      return {
        recordLlmGeneration(gen) {
          bucket.generations.push(gen);
        },
        recordToolCall(tool) {
          bucket.tools.push(tool);
        },
        recordStagePresentation(stage) {
          bucket.stages.push(stage);
        },
        recordCommentary(commentary) {
          bucket.commentaries.push(commentary);
        },
        end(endParams) {
          bucket.ends.push(endParams);
        },
      };
    },
    endCallTrace(params) {
      recorded.ends.push(params);
    },
  };

  return { tracer, recorded };
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe("LiveSidebandSession Langfuse tracer integration", () => {
  test("invokes call start, transcript, delegation, tool, stage, commentary, generation, and call end hooks", async () => {
    const sockets: WebSocket[] = [];
    const received: Array<{ type?: string; content?: string }> = [];
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await new Promise<void>((resolve) =>
      wss.once("listening", () => resolve()),
    );

    wss.on("connection", (ws) => {
      sockets.push(ws);
      ws.on("message", (data) => {
        received.push(JSON.parse(data.toString("utf8")));
      });
    });

    cleanups.push(async () => {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      for (const ws of sockets) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      await Promise.race([
        new Promise<void>((resolve) => wss.close(() => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 200)),
      ]);
    });

    const addr = wss.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Expected numeric port");
    }

    let fakeNow = 1_000;
    const { tracer, recorded } = createRecordingTracer();

    const brainRunner = createPiVoiceBrainRunner(({ onVisual }) => ({
      run() {
        return new Observable<BaseEvent>((subscriber) => {
          fakeNow += 50;
          subscriber.next({
            type: EventType.TOOL_CALL_START,
            toolCallId: "tc-1",
            toolCallName: "present_on_stage",
          } as BaseEvent);
          subscriber.next({
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: "tc-1",
            delta: '{"kind":"markdown","title":"Summary"}',
          } as BaseEvent);
          onVisual?.({
            id: "vis-1",
            kind: "markdown",
            title: "Summary",
            payload: "# Sprint Summary\nEverything is green.",
            updatedAt: new Date(fakeNow).toISOString(),
          });
          fakeNow += 40;
          subscriber.next({
            type: EventType.TOOL_CALL_END,
            toolCallId: "tc-1",
          } as BaseEvent);
          subscriber.next({
            type: EventType.TOOL_CALL_RESULT,
            toolCallId: "tc-1",
            content: 'Presented "Summary" on the main stage.',
          } as BaseEvent);
          fakeNow += 60;
          subscriber.next({
            type: EventType.TEXT_MESSAGE_CONTENT,
            delta: "I put the sprint summary on stage for you.",
          } as BaseEvent);
          subscriber.next({
            type: EventType.RUN_FINISHED,
          } as BaseEvent);
          subscriber.complete();
        });
      },
    }));

    const session = new LiveSidebandSession({
      callId: "call-tr1-1",
      ownerUserId: "user-tr1",
      sessionId: "sess-upstream-1",
      apiKey: "test-key",
      botId: "bot-tr1",
      voiceModel: "gpt-live-1.1",
      brainModel: "claude-sonnet-4-5",
      profile: { agentName: "Ada" },
      brainRunner,
      tracer,
      wsBaseUrl: `ws://127.0.0.1:${addr.port}`,
      now: () => fakeNow,
    });
    cleanups.push(() => session.close());

    await session.attach();

    const ws = sockets[0];
    expect(ws).toBeDefined();

    // Emit a user transcript turn and trigger a delegation.
    fakeNow += 100;
    ws?.send(
      JSON.stringify({
        type: "session.input_transcript.delta",
        delta: "Show me the sprint summary",
      }),
    );
    ws?.send(
      JSON.stringify({
        type: "session.delegation.created",
        delegation: { id: "del-1" },
      }),
    );

    // Wait for the final commentary to be sent over the sideband socket.
    const deadline = Date.now() + 2_000;
    while (
      !received.some((m) =>
        m.content?.includes("I put the sprint summary on stage"),
      )
    ) {
      if (Date.now() > deadline) {
        throw new Error("Timed out waiting for final commentary");
      }
      await new Promise((r) => setTimeout(r, 10));
    }

    fakeNow += 200;
    session.close();

    // 1. Call start & end
    expect(recorded.starts).toHaveLength(1);
    expect(recorded.starts[0]).toMatchObject({
      callId: "call-tr1-1",
      userId: "user-tr1",
      botId: "bot-tr1",
      botName: "Ada",
      voiceModel: "gpt-live-1.1",
      brainModel: "claude-sonnet-4-5",
      promptFiles: ["live-voice-system.md", "live-brain-system.md"],
    });
    expect(recorded.ends).toHaveLength(1);
    expect(recorded.ends[0]?.reason).toBe("idle");
    expect(recorded.ends[0]?.durationMs).toBeGreaterThan(0);

    // 2. Transcript turn
    expect(recorded.transcripts).toHaveLength(1);
    expect(recorded.transcripts[0]).toMatchObject({
      role: "user",
      text: "Show me the sprint summary",
    });

    // 3. Delegation, tool call, stage presentation, LLM generation, commentary
    expect(recorded.delegations).toHaveLength(1);
    const del = recorded.delegations[0]!;
    expect(del.start).toMatchObject({
      generation: 1,
      transcriptSnippet: "Show me the sprint summary",
      promptFiles: ["live-brain-system.md"],
    });

    expect(del.tools).toHaveLength(1);
    expect(del.tools[0]).toMatchObject({
      toolName: "present_on_stage",
      argsSummary: '{"kind":"markdown","title":"Summary"}',
      resultSummary: 'Presented "Summary" on the main stage.',
    });

    expect(del.stages).toHaveLength(1);
    expect(del.stages[0]).toMatchObject({
      kind: "markdown",
      title: "Summary",
      bytes: Buffer.byteLength(
        "# Sprint Summary\nEverything is green.",
        "utf8",
      ),
    });

    expect(del.generations).toHaveLength(1);
    expect(del.generations[0]).toMatchObject({
      model: "claude-sonnet-4-5",
      output: "I put the sprint summary on stage for you.",
    });

    expect(del.commentaries.length).toBeGreaterThanOrEqual(1);
    expect(
      del.commentaries.some((c) =>
        c.text.includes("I put the sprint summary on stage"),
      ),
    ).toBe(true);

    expect(del.ends).toHaveLength(1);
    expect(del.ends[0]).toMatchObject({
      aborted: false,
    });
    expect(del.ends[0]?.ttfcMs).toBeDefined();
  });
});
