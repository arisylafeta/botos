import { afterEach, describe, expect, test } from "bun:test";
import { LangfuseOtelSpanAttributes } from "@langfuse/tracing";
import { ExportResultCode } from "@opentelemetry/core";
import {
  InMemorySpanExporter,
  type ReadableSpan,
  type SpanExporter,
} from "@opentelemetry/sdk-trace-base";
import {
  createNoopVoiceCallTracer,
  createVoiceCallTracer,
  flushLangfuse,
  initLangfuseTelemetry,
  isLangfuseEnabled,
  shutdownLangfuse,
  VOICE_TRACE_TAGS,
} from "./langfuse";

afterEach(async () => {
  await shutdownLangfuse();
});

describe("Langfuse telemetry (no-op mode)", () => {
  test("stays disabled and never throws when env vars are unset", async () => {
    const initialized = initLangfuseTelemetry({ env: {} });
    expect(initialized).toBe(false);
    expect(isLangfuseEnabled()).toBe(false);

    const tracer = createVoiceCallTracer();
    expect(tracer).toBe(createNoopVoiceCallTracer());

    expect(() => {
      tracer.startCallTrace({
        callId: "call-noop-1",
        userId: "user-1",
        botId: "bot-1",
        botName: "Ada",
        voiceModel: "gpt-live-1.2",
        brainModel: "claude-sonnet-4-5",
        promptFiles: ["live-voice-system.md", "live-brain-system.md"],
      });
      tracer.recordTranscriptTurn({
        role: "user",
        text: "Hello Ada",
        timestampMs: 1000,
      });
      const delegation = tracer.startDelegationSpan({
        generation: 1,
        transcriptSnippet: "Hello Ada",
        promptFiles: ["live-brain-system.md"],
      });
      delegation.recordToolCall({
        toolName: "web_search",
        argsSummary: '{"q":"status"}',
        resultSummary: "ok",
        durationMs: 42,
      });
      delegation.recordLlmGeneration({
        model: "claude-sonnet-4-5",
        input: "prompt",
        output: "answer",
        durationMs: 120,
      });
      delegation.recordCommentary({ text: "Here is the answer.", ttfcMs: 130 });
      delegation.end({ ttfcMs: 130, aborted: false, durationMs: 150 });
      tracer.endCallTrace({ reason: "idle", durationMs: 500 });
    }).not.toThrow();

    await flushLangfuse();
  });

  test("stays disabled when only one of secret/public key is set", () => {
    expect(
      initLangfuseTelemetry({ env: { LANGFUSE_SECRET_KEY: "sk-lf-only" } }),
    ).toBe(false);
    expect(
      initLangfuseTelemetry({ env: { LANGFUSE_PUBLIC_KEY: "pk-lf-only" } }),
    ).toBe(false);
    expect(isLangfuseEnabled()).toBe(false);
  });
});

describe("Langfuse telemetry (enabled mode)", () => {
  test("exports call root trace and nested delegation, generation, tool, and commentary spans", async () => {
    const exporter = new InMemorySpanExporter();
    const initialized = initLangfuseTelemetry({
      publicKey: "pk-lf-test-key",
      secretKey: "sk-lf-test-key",
      baseUrl: "http://127.0.0.1:3300",
      exporter,
      exportMode: "immediate",
    });

    expect(initialized).toBe(true);
    expect(isLangfuseEnabled()).toBe(true);

    const tracer = createVoiceCallTracer();
    tracer.startCallTrace({
      callId: "call-123",
      userId: "user-456",
      botId: "bot-789",
      botName: "Sketchbook",
      voiceModel: "gpt-live-1.2",
      brainModel: "claude-sonnet-4-5",
      promptFiles: ["live-voice-system.md", "live-brain-system.md"],
    });

    tracer.recordTranscriptTurn({
      role: "user",
      text: "Show me the system diagram with Bearer secret_token_abc",
      timestampMs: 1_000,
    });

    const delegation = tracer.startDelegationSpan({
      generation: 1,
      transcriptSnippet: "Show me the system diagram",
      promptFiles: ["live-brain-system.md"],
    });

    delegation.recordToolCall({
      toolName: "web_search",
      argsSummary: '{"q":"system architecture"}',
      resultSummary: "Found 3 docs.",
      durationMs: 35,
    });

    delegation.recordLlmGeneration({
      model: "claude-sonnet-4-5",
      input: "User asked for system diagram",
      output: "I put the system diagram on stage.",
      durationMs: 210,
    });

    delegation.recordCommentary({
      text: "I put the system diagram on stage.",
      ttfcMs: 215,
    });

    delegation.end({
      ttfcMs: 215,
      aborted: false,
      durationMs: 220,
    });

    // Calling end twice must be idempotent.
    delegation.end({
      ttfcMs: 215,
      aborted: true,
      durationMs: 999,
    });

    tracer.endCallTrace({
      reason: "idle",
      durationMs: 1_200,
    });

    await flushLangfuse();

    const spans: ReadableSpan[] = exporter.getFinishedSpans();
    const byName = new Map(spans.map((span) => [span.name, span]));

    const root = byName.get("voice-call");
    expect(root).toBeDefined();
    expect(root?.attributes[LangfuseOtelSpanAttributes.TRACE_SESSION_ID]).toBe(
      "call-123",
    );
    expect(root?.attributes[LangfuseOtelSpanAttributes.TRACE_USER_ID]).toBe(
      "user-456",
    );
    expect(root?.attributes[LangfuseOtelSpanAttributes.TRACE_TAGS]).toEqual([
      ...VOICE_TRACE_TAGS,
    ]);
    expect(
      root?.attributes[`${LangfuseOtelSpanAttributes.TRACE_METADATA}.botId`],
    ).toBe("bot-789");
    expect(
      root?.attributes[
        `${LangfuseOtelSpanAttributes.TRACE_METADATA}.voiceModel`
      ],
    ).toBe("gpt-live-1.2");
    expect(
      root?.attributes[
        `${LangfuseOtelSpanAttributes.TRACE_METADATA}.brainModel`
      ],
    ).toBe("claude-sonnet-4-5");

    const transcript = byName.get("transcript.user");
    expect(transcript).toBeDefined();
    expect(transcript?.parentSpanContext?.spanId).toBe(
      root?.spanContext().spanId,
    );
    expect(
      String(
        transcript?.attributes[LangfuseOtelSpanAttributes.OBSERVATION_INPUT],
      ),
    ).toContain("Bearer [REDACTED]");

    const delegationSpan = byName.get("voice-delegation");
    expect(delegationSpan).toBeDefined();
    expect(delegationSpan?.parentSpanContext?.spanId).toBe(
      root?.spanContext().spanId,
    );
    expect(
      delegationSpan?.attributes[LangfuseOtelSpanAttributes.OBSERVATION_TYPE],
    ).toBe("agent");

    const toolSpan = byName.get("tool.web_search");
    expect(toolSpan).toBeDefined();
    expect(toolSpan?.parentSpanContext?.spanId).toBe(
      delegationSpan?.spanContext().spanId,
    );
    expect(
      toolSpan?.attributes[LangfuseOtelSpanAttributes.OBSERVATION_TYPE],
    ).toBe("tool");

    const genSpan = byName.get("pi-brain-generation");
    expect(genSpan).toBeDefined();
    expect(genSpan?.parentSpanContext?.spanId).toBe(
      delegationSpan?.spanContext().spanId,
    );
    expect(
      genSpan?.attributes[LangfuseOtelSpanAttributes.OBSERVATION_TYPE],
    ).toBe("generation");
    expect(
      genSpan?.attributes[LangfuseOtelSpanAttributes.OBSERVATION_MODEL],
    ).toBe("claude-sonnet-4-5");

    const commentarySpan = byName.get("session.commentary.append");
    expect(commentarySpan).toBeDefined();
    expect(commentarySpan?.parentSpanContext?.spanId).toBe(
      delegationSpan?.spanContext().spanId,
    );
  });

  test("tags a call with the voice model it actually ran, falling back to the default", async () => {
    const exporter = new InMemorySpanExporter();
    initLangfuseTelemetry({
      publicKey: "pk-lf-test-key",
      secretKey: "sk-lf-test-key",
      exporter,
      exportMode: "immediate",
    });
    // One tracer per call, as the sideband creates them.
    const pinned = createVoiceCallTracer();
    pinned.startCallTrace({
      callId: "call-pinned",
      userId: "user-1",
      voiceModel: "gpt-live-1.1",
    });
    pinned.endCallTrace({ reason: "hangup", durationMs: 1 });
    const fallback = createVoiceCallTracer();
    fallback.startCallTrace({ callId: "call-default", userId: "user-1" });
    fallback.endCallTrace({ reason: "hangup", durationMs: 1 });
    await flushLangfuse();

    const tagsOf = (callId: string) =>
      exporter
        .getFinishedSpans()
        .find(
          (span) =>
            span.name === "voice-call" &&
            span.attributes[LangfuseOtelSpanAttributes.TRACE_SESSION_ID] ===
              callId,
        )?.attributes[LangfuseOtelSpanAttributes.TRACE_TAGS];
    expect(tagsOf("call-pinned")).toEqual(["voice", "gpt-live-1.1"]);
    expect(tagsOf("call-default")).toEqual([...VOICE_TRACE_TAGS]);
    expect(VOICE_TRACE_TAGS).toEqual(["voice", "gpt-live-1.2"]);
  });

  test("swallows exporter failures safely without throwing", async () => {
    const failingExporter: SpanExporter = {
      export(_spans, resultCallback) {
        resultCallback({
          code: ExportResultCode.FAILED,
          error: new Error("simulated exporter outage"),
        });
      },
      shutdown() {
        return Promise.reject(new Error("simulated shutdown error"));
      },
      forceFlush() {
        return Promise.reject(new Error("simulated flush error"));
      },
    };

    expect(
      initLangfuseTelemetry({
        publicKey: "pk-lf-test-key",
        secretKey: "sk-lf-test-key",
        exporter: failingExporter,
        exportMode: "immediate",
      }),
    ).toBe(true);

    const tracer = createVoiceCallTracer();
    expect(() => {
      tracer.startCallTrace({ callId: "call-err", userId: "user-err" });
      const d = tracer.startDelegationSpan({
        generation: 1,
        transcriptSnippet: "test",
      });
      d.recordLlmGeneration({
        input: "in",
        output: "",
        error: "boom",
        durationMs: 10,
      });
      d.end({ aborted: false, durationMs: 10, error: "boom" });
      tracer.endCallTrace({ reason: "error", durationMs: 20 });
    }).not.toThrow();

    await expect(flushLangfuse()).resolves.toBeUndefined();
    await expect(shutdownLangfuse()).resolves.toBeUndefined();
  });
});
