/**
 * Direct Amazon Bedrock (`bedrock-converse-stream`) `StreamFn` preserving Vault-stored bearer tokens.
 *
 * `@mariozechner/pi-ai`'s `streamSimpleBedrock` runs `buildBaseOptions(...)`, which strips
 * provider-specific fields including `bearerToken` before calling `streamBedrock`. Calling `stream`
 * directly bypasses `streamSimple`'s option stripping while replicating `streamSimpleBedrock`'s
 * `maxTokens` default and Claude `reasoning` / `thinkingBudgets` handling.
 */

import type { StreamFn } from "@mariozechner/pi-agent-core";
import {
  type Api,
  type AssistantMessageEventStream,
  type BedrockOptions,
  type Context,
  type Model,
  type ProviderStreamOptions,
  type SimpleStreamOptions,
  stream,
  type ThinkingBudgets,
  type ThinkingLevel,
} from "@mariozechner/pi-ai";

const DEFAULT_THINKING_BUDGETS: Record<
  Exclude<ThinkingLevel, "xhigh">,
  number
> = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
};

const MIN_OUTPUT_TOKENS = 1024;
const MAX_DEFAULT_TOKENS = 32_000;

function getModelMatchCandidates(
  modelId: string,
  modelName?: string,
): string[] {
  const values = modelName ? [modelId, modelName] : [modelId];
  return values.flatMap((value) => {
    const lower = value.toLowerCase();
    return [lower, lower.replace(/[\s_.:]+/g, "-")];
  });
}

function isAnthropicClaudeModel(
  model: Pick<Model<Api>, "id" | "name">,
): boolean {
  const id = model.id.toLowerCase();
  const name = model.name?.toLowerCase() ?? "";
  return (
    id.includes("anthropic.claude") ||
    id.includes("anthropic/claude") ||
    name.includes("anthropic.claude") ||
    name.includes("anthropic/claude") ||
    name.includes("claude")
  );
}

function supportsAdaptiveThinking(
  modelId: string,
  modelName?: string,
): boolean {
  const candidates = getModelMatchCandidates(modelId, modelName);
  return candidates.some(
    (candidate) =>
      candidate.includes("opus-4-6") ||
      candidate.includes("opus-4-7") ||
      candidate.includes("sonnet-4-6"),
  );
}

function clampReasoningLevel(
  effort: ThinkingLevel,
): Exclude<ThinkingLevel, "xhigh"> {
  return effort === "xhigh" ? "high" : effort;
}

function adjustMaxTokensForThinking(
  baseMaxTokens: number,
  modelMaxTokens: number,
  reasoningLevel: ThinkingLevel,
  customBudgets?: ThinkingBudgets,
): { maxTokens: number; thinkingBudget: number } {
  const budgets = { ...DEFAULT_THINKING_BUDGETS, ...customBudgets };
  const level = clampReasoningLevel(reasoningLevel);
  let thinkingBudget = budgets[level];
  const rawMax = baseMaxTokens + thinkingBudget;
  const maxTokens =
    modelMaxTokens > 0 ? Math.min(rawMax, modelMaxTokens) : rawMax;
  if (maxTokens <= thinkingBudget) {
    thinkingBudget = Math.max(0, maxTokens - MIN_OUTPUT_TOKENS);
  }
  return { maxTokens, thinkingBudget };
}

/**
 * True when a resolved Pi model uses Amazon Bedrock Converse and has an explicit API key / bearer
 * token (e.g. saved in Vault) that must be forwarded via `BedrockOptions.bearerToken`.
 */
export function isBedrockBearerModel(
  model: Pick<Model<Api>, "api">,
  apiKey?: string | null,
): boolean {
  return model.api === "bedrock-converse-stream" && Boolean(apiKey?.trim());
}

/**
 * Builds `BedrockOptions` from `SimpleStreamOptions` while preserving `bearerToken` and matching
 * `streamSimpleBedrock`'s `maxTokens` and Claude thinking budget adjustments.
 */
export function buildBedrockStreamOptions(
  model: Model<Api>,
  options: SimpleStreamOptions | undefined,
  bearerToken: string,
): BedrockOptions {
  const base: BedrockOptions = {
    temperature: options?.temperature,
    maxTokens:
      options?.maxTokens ??
      (model.maxTokens > 0
        ? Math.min(model.maxTokens, MAX_DEFAULT_TOKENS)
        : undefined),
    signal: options?.signal,
    apiKey: options?.apiKey,
    transport: options?.transport,
    cacheRetention: options?.cacheRetention,
    sessionId: options?.sessionId,
    headers: options?.headers,
    onPayload: options?.onPayload,
    onResponse: options?.onResponse,
    timeoutMs: options?.timeoutMs,
    maxRetries: options?.maxRetries,
    maxRetryDelayMs: options?.maxRetryDelayMs,
    metadata: options?.metadata,
    bearerToken,
  };

  if (!options?.reasoning) {
    return { ...base, reasoning: undefined };
  }

  if (
    isAnthropicClaudeModel(model) &&
    !supportsAdaptiveThinking(model.id, model.name)
  ) {
    const adjusted = adjustMaxTokensForThinking(
      base.maxTokens || 0,
      model.maxTokens,
      options.reasoning,
      options.thinkingBudgets,
    );
    const level = clampReasoningLevel(options.reasoning);
    return {
      ...base,
      maxTokens: adjusted.maxTokens,
      reasoning: options.reasoning,
      thinkingBudgets: {
        ...(options.thinkingBudgets || {}),
        [level]: adjusted.thinkingBudget,
      },
    };
  }

  return {
    ...base,
    reasoning: options.reasoning,
    thinkingBudgets: options.thinkingBudgets,
  };
}

export type BedrockStreamDispatch = (
  model: Model<Api>,
  context: Context,
  options: BedrockOptions,
) => AssistantMessageEventStream;

/**
 * Creates a Pi `StreamFn` that dispatches directly to `stream(...)` (i.e. `streamBedrock`) with
 * `bearerToken` preserved instead of going through `streamSimpleBedrock`.
 */
export function createBedrockBearerStreamFn(
  bearerToken: string,
  dispatch: BedrockStreamDispatch = (model, context, options) =>
    stream(model, context, options as ProviderStreamOptions),
): StreamFn {
  return (model, context, streamOptions) =>
    dispatch(
      model,
      context,
      buildBedrockStreamOptions(model, streamOptions, bearerToken),
    );
}
