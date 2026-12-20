/**
 * Langfuse OpenTelemetry tracing for BotOS voice calls and Pi brain delegations.
 *
 * Zero-cost no-op when `LANGFUSE_SECRET_KEY` or `LANGFUSE_PUBLIC_KEY` is unset:
 * no OpenTelemetry tracer provider or span processor is initialized, and
 * `createVoiceCallTracer()` returns a shared no-op singleton.
 *
 * When configured, registers a lightweight `BasicTracerProvider` with
 * `LangfuseSpanProcessor` via `setLangfuseTracerProvider` (isolated from any
 * global OTel provider and Bun-compatible without `@opentelemetry/sdk-node`).
 *
 * Telemetry failures are strictly non-fatal and are always swallowed so they
 * can never disrupt a live voice call.
 */
import { LangfuseSpanProcessor } from "@langfuse/otel";
import {
  type LangfuseAgent,
  LangfuseOtelSpanAttributes,
  type LangfuseSpan,
  setLangfuseTracerProvider,
  startObservation,
} from "@langfuse/tracing";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BasicTracerProvider,
  type SpanExporter,
} from "@opentelemetry/sdk-trace-base";

export const DEFAULT_LANGFUSE_BASE_URL = "http://127.0.0.1:3300";
export const VOICE_TRACE_TAGS = ["voice", "gpt-live-1.1"] as const;

const MAX_TRACE_TEXT_CHARS = 8_000;
const MAX_SUMMARY_CHARS = 1_000;

export type CallTraceStartParams = {
  callId: string;
  userId: string;
  botId?: string;
  botName?: string;
  voiceModel?: string;
  brainModel?: string;
  promptFiles?: string[];
};

export type TranscriptTurnParams = {
  role: "user" | "assistant";
  text: string;
  timestampMs?: number;
};

export type DelegationSpanStartParams = {
  generation: number;
  transcriptSnippet: string;
  promptFiles?: string[];
};

export type LlmGenerationParams = {
  model?: string;
  input: string;
  output: string;
  durationMs?: number;
  error?: string;
};

export type ToolCallTraceParams = {
  toolName: string;
  argsSummary?: string;
  resultSummary?: string;
  durationMs?: number;
  error?: string;
};

export type StagePresentationTraceParams = {
  kind: string;
  title: string;
  bytes: number;
};

export type CommentaryTraceParams = {
  text: string;
  ttfcMs?: number;
};

export type DelegationSpanEndParams = {
  ttfcMs?: number;
  aborted: boolean;
  durationMs: number;
  error?: string;
};

export type CallTraceEndParams = {
  reason: string;
  durationMs: number;
};

export interface DelegationTraceHandle {
  recordLlmGeneration(params: LlmGenerationParams): void;
  recordToolCall(params: ToolCallTraceParams): void;
  recordStagePresentation(params: StagePresentationTraceParams): void;
  recordCommentary(params: CommentaryTraceParams): void;
  end(params: DelegationSpanEndParams): void;
}

export interface VoiceCallTracer {
  startCallTrace(params: CallTraceStartParams): void;
  recordTranscriptTurn(params: TranscriptTurnParams): void;
  startDelegationSpan(params: DelegationSpanStartParams): DelegationTraceHandle;
  endCallTrace(params: CallTraceEndParams): void;
}

export type LangfuseInitOptions = {
  env?: Record<string, string | undefined>;
  publicKey?: string;
  secretKey?: string;
  baseUrl?: string;
  environment?: string;
  serviceName?: string;
  /** Custom OTel SpanExporter (intended for unit tests with InMemorySpanExporter). */
  exporter?: SpanExporter;
  exportMode?: "immediate" | "batched";
};

type LangfuseRuntimeState = {
  provider: BasicTracerProvider;
  processor: LangfuseSpanProcessor;
};

let runtimeState: LangfuseRuntimeState | null = null;

function redactSensitiveText(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]");
}

function maskSpanData({ data }: { data: unknown }): unknown {
  if (typeof data === "string") {
    return redactSensitiveText(data);
  }
  if (Array.isArray(data)) {
    return data.map((item) => maskSpanData({ data: item }));
  }
  if (data && typeof data === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      out[key] = maskSpanData({ data: value });
    }
    return out;
  }
  return data;
}

function clipText(text: string, maxChars: number): string {
  const clean = redactSensitiveText(text);
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

export function isLangfuseEnabled(): boolean {
  return runtimeState !== null;
}

/**
 * Initializes Langfuse OpenTelemetry tracing when credentials are configured.
 * Returns `true` if tracing is active, or `false` if running in no-op mode.
 */
export function initLangfuseTelemetry(
  options: LangfuseInitOptions = {},
): boolean {
  if (runtimeState) {
    return true;
  }

  const env = options.env ?? process.env;
  const secretKey =
    options.secretKey?.trim() || env.LANGFUSE_SECRET_KEY?.trim() || "";
  const publicKey =
    options.publicKey?.trim() || env.LANGFUSE_PUBLIC_KEY?.trim() || "";

  if (!options.exporter && (!secretKey || !publicKey)) {
    return false;
  }

  const baseUrl =
    options.baseUrl?.trim() ||
    env.LANGFUSE_BASE_URL?.trim() ||
    DEFAULT_LANGFUSE_BASE_URL;
  const environment =
    options.environment?.trim() ||
    env.LANGFUSE_TRACING_ENVIRONMENT?.trim() ||
    undefined;
  const serviceName =
    options.serviceName?.trim() ||
    env.OTEL_SERVICE_NAME?.trim() ||
    "botos-server";

  try {
    const processor = new LangfuseSpanProcessor({
      publicKey: publicKey || "pk-lf-test",
      secretKey: secretKey || "sk-lf-test",
      baseUrl,
      ...(environment ? { environment } : {}),
      ...(options.exporter ? { exporter: options.exporter } : {}),
      exportMode: options.exportMode ?? "batched",
      mask: maskSpanData,
    });

    const provider = new BasicTracerProvider({
      resource: resourceFromAttributes({
        "service.name": serviceName,
      }),
      spanProcessors: [processor],
    });

    setLangfuseTracerProvider(provider);
    runtimeState = { provider, processor };
    return true;
  } catch {
    runtimeState = null;
    return false;
  }
}

/**
 * Flushes pending Langfuse spans without throwing.
 */
export async function flushLangfuse(): Promise<void> {
  const state = runtimeState;
  if (!state) return;
  try {
    await state.processor.forceFlush();
  } catch {
    // Telemetry flush errors must never disrupt runtime operations.
  }
}

/**
 * Gracefully flushes and shuts down the Langfuse tracer provider.
 */
export async function shutdownLangfuse(): Promise<void> {
  const state = runtimeState;
  runtimeState = null;
  if (!state) return;
  try {
    await state.processor.forceFlush();
  } catch {
    // Ignore flush errors on shutdown.
  }
  try {
    await state.provider.shutdown();
  } catch {
    // Ignore shutdown errors.
  }
  try {
    setLangfuseTracerProvider(null);
  } catch {
    // Ignore reset errors.
  }
}

const NOOP_DELEGATION_HANDLE: DelegationTraceHandle = Object.freeze({
  recordLlmGeneration() {},
  recordToolCall() {},
  recordStagePresentation() {},
  recordCommentary() {},
  end() {},
});

const NOOP_VOICE_CALL_TRACER: VoiceCallTracer = Object.freeze({
  startCallTrace() {},
  recordTranscriptTurn() {},
  startDelegationSpan() {
    return NOOP_DELEGATION_HANDLE;
  },
  endCallTrace() {},
});

export function createNoopVoiceCallTracer(): VoiceCallTracer {
  return NOOP_VOICE_CALL_TRACER;
}

class LangfuseDelegationHandle implements DelegationTraceHandle {
  private ended = false;

  constructor(
    private readonly span: LangfuseAgent,
    private readonly sessionId: string,
    private readonly userId: string,
  ) {}

  private stampIdentity(otelSpan: {
    setAttributes: (attrs: Record<string, string>) => void;
  }): void {
    otelSpan.setAttributes({
      [LangfuseOtelSpanAttributes.TRACE_SESSION_ID]: this.sessionId,
      [LangfuseOtelSpanAttributes.TRACE_USER_ID]: this.userId,
    });
  }

  recordLlmGeneration(params: LlmGenerationParams): void {
    try {
      const gen = this.span.startObservation(
        "pi-brain-generation",
        {
          ...(params.model ? { model: params.model } : {}),
          input: clipText(params.input, MAX_TRACE_TEXT_CHARS),
          output: clipText(params.output, MAX_TRACE_TEXT_CHARS),
          metadata: {
            ...(params.durationMs !== undefined
              ? { durationMs: params.durationMs }
              : {}),
          },
          ...(params.error
            ? {
                level: "ERROR" as const,
                statusMessage: clipText(params.error, MAX_SUMMARY_CHARS),
              }
            : {}),
        },
        { asType: "generation" },
      );
      this.stampIdentity(gen.otelSpan);
      gen.end();
    } catch {
      // Never allow telemetry failures to break a voice delegation.
    }
  }

  recordToolCall(params: ToolCallTraceParams): void {
    try {
      const toolSpan = this.span.startObservation(
        `tool.${params.toolName}`,
        {
          ...(params.argsSummary !== undefined
            ? { input: clipText(params.argsSummary, MAX_SUMMARY_CHARS) }
            : {}),
          ...(params.resultSummary !== undefined
            ? { output: clipText(params.resultSummary, MAX_SUMMARY_CHARS) }
            : {}),
          metadata: {
            toolName: params.toolName,
            ...(params.durationMs !== undefined
              ? { durationMs: params.durationMs }
              : {}),
          },
          ...(params.error
            ? {
                level: "ERROR" as const,
                statusMessage: clipText(params.error, MAX_SUMMARY_CHARS),
              }
            : {}),
        },
        { asType: "tool" },
      );
      this.stampIdentity(toolSpan.otelSpan);
      toolSpan.end();
    } catch {
      // Never allow telemetry failures to break a voice delegation.
    }
  }

  recordStagePresentation(params: StagePresentationTraceParams): void {
    try {
      const event = this.span.startObservation(
        "present_on_stage",
        {
          input: {
            kind: params.kind,
            title: clipText(params.title, MAX_SUMMARY_CHARS),
            bytes: params.bytes,
          },
          metadata: {
            kind: params.kind,
            title: clipText(params.title, MAX_SUMMARY_CHARS),
            bytes: params.bytes,
          },
        },
        { asType: "event" },
      );
      this.stampIdentity(event.otelSpan);
    } catch {
      // Never allow telemetry failures to break a voice delegation.
    }
  }

  recordCommentary(params: CommentaryTraceParams): void {
    try {
      const event = this.span.startObservation(
        "session.commentary.append",
        {
          output: clipText(params.text, MAX_TRACE_TEXT_CHARS),
          metadata: {
            chars: params.text.length,
            ...(params.ttfcMs !== undefined ? { ttfcMs: params.ttfcMs } : {}),
          },
        },
        { asType: "event" },
      );
      this.stampIdentity(event.otelSpan);
    } catch {
      // Never allow telemetry failures to break a voice delegation.
    }
  }

  end(params: DelegationSpanEndParams): void {
    if (this.ended) return;
    this.ended = true;
    try {
      this.span.update({
        metadata: {
          aborted: params.aborted,
          durationMs: params.durationMs,
          ...(params.ttfcMs !== undefined ? { ttfcMs: params.ttfcMs } : {}),
        },
        ...(params.error
          ? {
              level: "ERROR" as const,
              statusMessage: clipText(params.error, MAX_SUMMARY_CHARS),
            }
          : params.aborted
            ? {
                level: "WARNING" as const,
                statusMessage: "aborted",
              }
            : {}),
      });
      this.span.end();
    } catch {
      // Never allow telemetry failures to break a voice delegation.
    }
  }
}

class LangfuseVoiceCallTracer implements VoiceCallTracer {
  private rootSpan: LangfuseSpan | null = null;
  private sessionId = "";
  private userId = "";
  private ended = false;

  startCallTrace(params: CallTraceStartParams): void {
    if (this.rootSpan || !isLangfuseEnabled()) return;
    try {
      this.sessionId = params.callId;
      this.userId = params.userId;

      const metadata: Record<string, unknown> = {
        callId: params.callId,
        ...(params.botId ? { botId: params.botId } : {}),
        ...(params.botName ? { botName: params.botName } : {}),
        ...(params.voiceModel ? { voiceModel: params.voiceModel } : {}),
        ...(params.brainModel ? { brainModel: params.brainModel } : {}),
        ...(params.promptFiles && params.promptFiles.length > 0
          ? { promptFiles: params.promptFiles }
          : {}),
      };

      const root = startObservation("voice-call", { metadata });
      const traceAttrs: Record<string, string | string[]> = {
        [LangfuseOtelSpanAttributes.TRACE_NAME]: "voice-call",
        [LangfuseOtelSpanAttributes.TRACE_SESSION_ID]: params.callId,
        [LangfuseOtelSpanAttributes.TRACE_USER_ID]: params.userId,
        [LangfuseOtelSpanAttributes.TRACE_TAGS]: [...VOICE_TRACE_TAGS],
        [`${LangfuseOtelSpanAttributes.TRACE_METADATA}.callId`]: params.callId,
      };
      if (params.botId) {
        traceAttrs[`${LangfuseOtelSpanAttributes.TRACE_METADATA}.botId`] =
          params.botId;
      }
      if (params.botName) {
        traceAttrs[`${LangfuseOtelSpanAttributes.TRACE_METADATA}.botName`] =
          params.botName;
      }
      if (params.voiceModel) {
        traceAttrs[`${LangfuseOtelSpanAttributes.TRACE_METADATA}.voiceModel`] =
          params.voiceModel;
      }
      if (params.brainModel) {
        traceAttrs[`${LangfuseOtelSpanAttributes.TRACE_METADATA}.brainModel`] =
          params.brainModel;
      }
      if (params.promptFiles && params.promptFiles.length > 0) {
        traceAttrs[`${LangfuseOtelSpanAttributes.TRACE_METADATA}.promptFiles`] =
          JSON.stringify(params.promptFiles);
      }

      root.otelSpan.setAttributes(traceAttrs);
      this.rootSpan = root;
    } catch {
      this.rootSpan = null;
    }
  }

  recordTranscriptTurn(params: TranscriptTurnParams): void {
    if (!this.rootSpan || this.ended) return;
    try {
      const event = this.rootSpan.startObservation(
        `transcript.${params.role}`,
        {
          input: {
            role: params.role,
            text: clipText(params.text, MAX_TRACE_TEXT_CHARS),
          },
          metadata: {
            role: params.role,
            ...(params.timestampMs !== undefined
              ? { timestampMs: params.timestampMs }
              : {}),
          },
        },
        { asType: "event" },
      );
      event.otelSpan.setAttributes({
        [LangfuseOtelSpanAttributes.TRACE_SESSION_ID]: this.sessionId,
        [LangfuseOtelSpanAttributes.TRACE_USER_ID]: this.userId,
      });
    } catch {
      // Never allow telemetry failures to break a voice call.
    }
  }

  startDelegationSpan(
    params: DelegationSpanStartParams,
  ): DelegationTraceHandle {
    if (!this.rootSpan || this.ended) {
      return NOOP_DELEGATION_HANDLE;
    }
    try {
      const delegationSpan = this.rootSpan.startObservation(
        "voice-delegation",
        {
          input: {
            transcriptSnippet: clipText(
              params.transcriptSnippet,
              MAX_TRACE_TEXT_CHARS,
            ),
          },
          metadata: {
            generation: params.generation,
            ...(params.promptFiles && params.promptFiles.length > 0
              ? { promptFiles: params.promptFiles }
              : {}),
          },
        },
        { asType: "agent" },
      );
      delegationSpan.otelSpan.setAttributes({
        [LangfuseOtelSpanAttributes.TRACE_SESSION_ID]: this.sessionId,
        [LangfuseOtelSpanAttributes.TRACE_USER_ID]: this.userId,
      });
      return new LangfuseDelegationHandle(
        delegationSpan,
        this.sessionId,
        this.userId,
      );
    } catch {
      return NOOP_DELEGATION_HANDLE;
    }
  }

  endCallTrace(params: CallTraceEndParams): void {
    if (!this.rootSpan || this.ended) return;
    this.ended = true;
    try {
      this.rootSpan.update({
        metadata: {
          reason: params.reason,
          durationMs: params.durationMs,
        },
      });
      this.rootSpan.end();
    } catch {
      // Never allow telemetry failures to break teardown.
    } finally {
      this.rootSpan = null;
      void flushLangfuse();
    }
  }
}

/**
 * Returns a real `VoiceCallTracer` when Langfuse is enabled, or a zero-cost
 * no-op tracer otherwise.
 */
export function createVoiceCallTracer(): VoiceCallTracer {
  if (!isLangfuseEnabled()) {
    return NOOP_VOICE_CALL_TRACER;
  }
  return new LangfuseVoiceCallTracer();
}
