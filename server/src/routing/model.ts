import { completeSimple, type SimpleStreamOptions } from "@mariozechner/pi-ai";
import {
  ensurePiProvidersRegistered,
  omitDisabledThinking,
  PiProviderAuthError,
  type PiProviderId,
  resolvePiProviderAuth,
} from "../runtime";

/** Structural subset of `RuntimeModel` needed by routing/utility model calls. */
export type RoutingModelConfig = {
  provider: PiProviderId;
  defaultModel: string;
  plan?: { provider: "claude" | "chatgpt" };
};

/** Thrown when no API key or subscription plan is configured for the deployment model. */
export class ModelNotConfiguredError extends Error {
  constructor() {
    super("no model key");
    this.name = "ModelNotConfiguredError";
  }
}

/** JSON Schema a provider response must conform to when supported. */
export type ModelAnswerSchema = {
  name: string;
  schema: Record<string, unknown>;
};

export type ModelCallOptions = {
  schema?: ModelAnswerSchema;
};

export type ModelCompleter = (
  prompt: string,
  signal?: AbortSignal,
  options?: ModelCallOptions,
) => Promise<string>;

function isSchemaRefusal(errorMessage: string | undefined): boolean {
  return Boolean(
    errorMessage &&
      /\b400\b|invalid_request_error|response_format|output_config|json_schema|structured output|schema/i.test(
        errorMessage,
      ),
  );
}

function isAbortOrTimeout(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

/** Injects structured-output formatting via Pi's `onPayload` hook on top of `omitDisabledThinking`. */
function buildPayloadHook(
  schema?: ModelAnswerSchema,
): NonNullable<SimpleStreamOptions["onPayload"]> {
  return (payload, model) => {
    const adjusted = omitDisabledThinking(payload, model);
    const base = adjusted ?? payload;
    if (!base || typeof base !== "object") return adjusted;

    if (model.api === "anthropic-messages") {
      return schema
        ? {
            ...base,
            output_config: {
              format: { type: "json_schema", schema: schema.schema },
            },
          }
        : adjusted;
    }

    if (model.api === "openai-completions") {
      return {
        ...base,
        response_format: schema
          ? {
              type: "json_schema",
              json_schema: {
                name: schema.name,
                schema: schema.schema,
                strict: true,
              },
            }
          : { type: "json_object" },
      };
    }

    if (
      model.api === "openai-responses" ||
      model.api === "azure-openai-responses" ||
      model.api === "openai-codex-responses"
    ) {
      return {
        ...base,
        text: {
          format: schema
            ? {
                type: "json_schema",
                name: schema.name,
                schema: schema.schema,
                strict: true,
              }
            : { type: "json_object" },
        },
      };
    }

    return adjusted;
  };
}

/** Single-shot model completer over Pi `completeSimple` for router, reviewer, and skill chooser. */
export function createModelCompleter(deps: {
  model: RoutingModelConfig;
  resolveApiKey: () => Promise<string | null>;
  timeoutMs?: number;
  maxTokens?: number;
  fastModel?: string | (() => string | undefined);
}): ModelCompleter {
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const maxTokens = deps.maxTokens ?? 1024;

  return async (prompt, signal, options) => {
    const fast =
      typeof deps.fastModel === "function" ? deps.fastModel() : deps.fastModel;
    const models =
      fast && fast !== deps.model.defaultModel
        ? [fast, deps.model.defaultModel]
        : [deps.model.defaultModel];

    signal?.throwIfAborted();
    const rawKey = await deps.resolveApiKey();
    signal?.throwIfAborted();
    const key = rawKey?.trim() || null;
    if (!key && deps.model.provider !== "ollama") {
      throw new ModelNotConfiguredError();
    }

    ensurePiProvidersRegistered();

    const nonRetryable = new WeakSet<Error>();
    const callOnce = async (modelId: string, schema?: ModelAnswerSchema) => {
      let resolved: Awaited<ReturnType<typeof resolvePiProviderAuth>>;
      try {
        resolved = await resolvePiProviderAuth({
          provider: deps.model.provider,
          model: modelId,
          apiKey: key,
          env: process.env,
        });
      } catch (error) {
        if (error instanceof PiProviderAuthError) {
          throw new ModelNotConfiguredError();
        }
        throw error;
      }

      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const callSignal = signal
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal;

      const message = await completeSimple(
        resolved.model,
        {
          messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
        },
        {
          apiKey: resolved.apiKey,
          maxTokens,
          signal: callSignal,
          timeoutMs,
          maxRetries: 0,
          onPayload: buildPayloadHook(schema),
        },
      );
      if (signal?.aborted) signal.throwIfAborted();
      if (timeoutSignal.aborted || message.stopReason === "aborted") {
        const err = new Error(message.errorMessage || "router model timed out");
        nonRetryable.add(err);
        throw err;
      }
      return message;
    };

    let lastError: Error | undefined;
    for (const modelId of models) {
      signal?.throwIfAborted();
      let message: Awaited<ReturnType<typeof callOnce>>;
      try {
        message = await callOnce(modelId, options?.schema);
        // Retry once without schema if the model/gateway rejects structured output.
        if (
          message.stopReason === "error" &&
          options?.schema &&
          isSchemaRefusal(message.errorMessage)
        ) {
          message = await callOnce(modelId);
        }
      } catch (error) {
        if (error instanceof ModelNotConfiguredError) throw error;
        if (signal?.aborted) signal.throwIfAborted();
        if (isAbortOrTimeout(error)) throw error;
        if (error instanceof Error && nonRetryable.has(error)) throw error;
        lastError = error instanceof Error ? error : new Error(String(error));
        continue;
      }

      if (message.stopReason === "error") {
        lastError = new Error(message.errorMessage || "router model error");
        continue;
      }

      const text = message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
      if (!text) throw new Error("router model returned no text");
      return text;
    }

    throw lastError ?? new Error("router model error");
  };
}

/** Pass-one skill chooser on the deployment model; logs each distinct failure reason once. */
export function createSkillChooser(
  model: RoutingModelConfig,
  resolveApiKey: () => Promise<string | null>,
): (prompt: string, signal?: AbortSignal) => Promise<string> {
  const complete = createModelCompleter({ model, resolveApiKey });
  const said = new Set<string>();
  return async (prompt, signal) => {
    try {
      return await complete(prompt, signal);
    } catch (error) {
      if (!signal?.aborted) {
        const reason = (error instanceof Error ? error.message : String(error))
          .replace(/\s+/g, " ")
          .slice(0, 300);
        if (!said.has(reason)) {
          said.add(reason);
          console.warn(
            JSON.stringify({
              type: "tool-selection-unavailable",
              reason,
              ...(model.plan ? { plan: model.plan.provider } : {}),
            }),
          );
        }
      }
      throw error;
    }
  };
}

const FAST_ROUTING_MODELS: Partial<Record<PiProviderId, string>> = {
  anthropic: "claude-haiku-5-5",
  openai: "gpt-6-luna",
};

/** Small model tried ahead of the deployment model for untagged message routing. */
export function routingModelFor(
  model: RoutingModelConfig,
  environment: Record<string, string | undefined>,
): string | undefined {
  const configured = environment.ROUTER_MODEL?.trim();
  if (configured) return configured;
  const gateway =
    model.provider === "anthropic"
      ? environment.ANTHROPIC_BASE_URL
      : environment.OPENAI_BASE_URL;
  if (gateway?.trim()) return undefined;
  return FAST_ROUTING_MODELS[model.provider];
}

/** OpenAI-compatible `/chat/completions` URL, appending `/v1` only when absent. */
export function chatCompletionsUrl(
  environment: Record<string, string | undefined>,
): string {
  const base = (
    environment.OPENAI_BASE_URL?.trim() || "https://api.openai.com"
  ).replace(/\/+$/, "");
  return /\/v\d+$/.test(base)
    ? `${base}/chat/completions`
    : `${base}/v1/chat/completions`;
}

/** Native Anthropic `/messages` URL, appending `/v1` only when absent. */
export function anthropicMessagesUrl(
  environment: Record<string, string | undefined>,
): string {
  const base = (
    environment.ANTHROPIC_BASE_URL?.trim() || "https://api.anthropic.com"
  ).replace(/\/+$/, "");
  return /\/v\d+$/.test(base) ? `${base}/messages` : `${base}/v1/messages`;
}
