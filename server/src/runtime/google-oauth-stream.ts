/**
 * Direct OAuth Bearer streaming transport for Google Gemini (`google-generative-ai`) in Pi.
 *
 * `@mariozechner/pi-ai`'s built-in `streamSimpleGoogle` wraps `@google/genai`'s `GoogleGenAI({ apiKey })`,
 * which refuses to run without an API key and injects `x-goog-api-key` from `process.env.GEMINI_API_KEY`.
 * When authenticating with a Google OAuth Bearer token, Google expects ONLY `Authorization: Bearer <token>`
 * (plus optional `x-goog-user-project`) and NO `x-goog-api-key` header or `?key=` query parameter.
 */

import type { StreamFn } from "@mariozechner/pi-agent-core";
import {
  type Api,
  type AssistantMessage,
  type Context,
  calculateCost,
  createAssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
  type StopReason,
  type TextContent,
  type ThinkingContent,
  type ToolCall,
} from "@mariozechner/pi-ai";

type GeminiPart = {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: { mimeType: string; data: string };
  functionCall?: {
    name: string;
    args?: Record<string, unknown>;
    id?: string;
  };
  functionResponse?: {
    name: string;
    id?: string;
    response: Record<string, unknown>;
  };
};

type GeminiContent = {
  role: "user" | "model";
  parts: GeminiPart[];
};

type GeminiSseChunk = {
  responseId?: string;
  candidates?: Array<{
    index?: number;
    content?: { parts?: GeminiPart[] };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
  error?: { message?: string; status?: string; code?: number };
};

let toolCallCounter = 0;

function mapGeminiFinishReason(reason: string | undefined): StopReason {
  switch (reason) {
    case "STOP":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
    case "MALFORMED_FUNCTION_CALL":
    case "OTHER":
      return "error";
    default:
      return "stop";
  }
}

function buildGeminiContents(context: Context): GeminiContent[] {
  const contents: GeminiContent[] = [];

  for (const message of context.messages) {
    if (message.role === "user") {
      const parts: GeminiPart[] = [];
      if (typeof message.content === "string") {
        if (message.content) parts.push({ text: message.content });
      } else {
        for (const item of message.content) {
          if (item.type === "text" && item.text) {
            parts.push({ text: item.text });
          } else if (item.type === "image") {
            parts.push({
              inlineData: { mimeType: item.mimeType, data: item.data },
            });
          }
        }
      }
      if (parts.length > 0) {
        contents.push({ role: "user", parts });
      }
    } else if (message.role === "assistant") {
      const parts: GeminiPart[] = [];
      for (const block of message.content) {
        if (block.type === "text" && block.text) {
          parts.push({
            text: block.text,
            ...(block.textSignature
              ? { thoughtSignature: block.textSignature }
              : {}),
          });
        } else if (block.type === "thinking" && block.thinking) {
          parts.push({
            text: block.thinking,
            thought: true,
            ...(block.thinkingSignature
              ? { thoughtSignature: block.thinkingSignature }
              : {}),
          });
        } else if (block.type === "toolCall") {
          parts.push({
            functionCall: {
              name: block.name,
              args: block.arguments,
              ...(block.id ? { id: block.id } : {}),
            },
            ...(block.thoughtSignature
              ? { thoughtSignature: block.thoughtSignature }
              : {}),
          });
        }
      }
      if (parts.length > 0) {
        contents.push({ role: "model", parts });
      }
    } else if (message.role === "toolResult") {
      const text = message.content
        .filter((item): item is TextContent => item.type === "text")
        .map((item) => item.text)
        .join("\n");
      const responsePayload: Record<string, unknown> = message.isError
        ? { error: text || "Tool execution failed" }
        : { output: text };
      const part: GeminiPart = {
        functionResponse: {
          name: message.toolName,
          ...(message.toolCallId ? { id: message.toolCallId } : {}),
          response: responsePayload,
        },
      };
      const previous = contents.at(-1);
      if (
        previous?.role === "user" &&
        previous.parts.some((existing) => existing.functionResponse)
      ) {
        previous.parts.push(part);
      } else {
        contents.push({ role: "user", parts: [part] });
      }
    }
  }

  return contents;
}

function buildGeminiRequestBody(
  context: Context,
  options?: SimpleStreamOptions,
): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = {};
  if (options?.temperature !== undefined) {
    generationConfig.temperature = options.temperature;
  }
  if (options?.maxTokens !== undefined) {
    generationConfig.maxOutputTokens = options.maxTokens;
  }

  const body: Record<string, unknown> = {
    contents: buildGeminiContents(context),
  };

  if (context.systemPrompt) {
    body.systemInstruction = { parts: [{ text: context.systemPrompt }] };
  }
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }
  if (context.tools && context.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: context.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parametersJsonSchema: tool.parameters,
        })),
      },
    ];
  }

  return body;
}

/**
 * Returns true when `model` is a Google Gemini model authenticated via an OAuth Bearer header
 * without an API key — the case that must bypass `@google/genai`'s `x-goog-api-key` client.
 */
export function isGoogleOAuthBearerModel(
  model: Model<Api>,
  apiKey: string | undefined,
): boolean {
  if (model.api !== "google-generative-ai") return false;
  if (apiKey?.trim()) return false;
  const auth = model.headers?.Authorization ?? model.headers?.authorization;
  return typeof auth === "string" && auth.startsWith("Bearer ");
}

/**
 * Pi `StreamFn` for Google Gemini using OAuth Bearer authentication directly against
 * `POST {baseUrl}/models/{id}:streamGenerateContent?alt=sse`.
 */
export const streamGoogleOAuth: StreamFn = (model, context, options) => {
  const stream = createAssistantMessageEventStream();

  (async () => {
    const output: AssistantMessage = {
      role: "assistant",
      content: [],
      api: "google-generative-ai",
      provider: model.provider,
      model: model.id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };

    try {
      const baseUrl = (
        model.baseUrl || "https://generativelanguage.googleapis.com/v1beta"
      ).replace(/\/+$/, "");
      const modelName = model.id.replace(/^models\//, "");
      const url = `${baseUrl}/models/${encodeURIComponent(modelName)}:streamGenerateContent?alt=sse`;

      const headers = new Headers({
        "content-type": "application/json",
        accept: "text/event-stream",
      });
      for (const source of [model.headers, options?.headers]) {
        if (!source) continue;
        for (const [key, value] of Object.entries(source)) {
          if (key.toLowerCase() === "x-goog-api-key") continue;
          headers.set(key, value);
        }
      }

      let body: unknown = buildGeminiRequestBody(context, options);
      const nextPayload = await options?.onPayload?.(body, model);
      if (nextPayload !== undefined) {
        body = nextPayload;
      }

      const response = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: options?.signal,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "");
        throw new Error(
          `Google Gemini OAuth request failed (HTTP ${response.status})${errorText ? `: ${errorText.slice(0, 300)}` : ""}`,
        );
      }

      if (!response.body) {
        throw new Error("Google Gemini returned an empty response stream.");
      }

      stream.push({ type: "start", partial: output });

      let currentBlock: TextContent | ThinkingContent | null = null;
      const blocks = output.content;
      const blockIndex = () => blocks.length - 1;

      const closeCurrentBlock = () => {
        if (!currentBlock) return;
        if (currentBlock.type === "text") {
          stream.push({
            type: "text_end",
            contentIndex: blockIndex(),
            content: currentBlock.text,
            partial: output,
          });
        } else {
          stream.push({
            type: "thinking_end",
            contentIndex: blockIndex(),
            content: currentBlock.thinking,
            partial: output,
          });
        }
        currentBlock = null;
      };

      const processChunk = (chunk: GeminiSseChunk) => {
        if (chunk.error) {
          throw new Error(
            chunk.error.message || "Google Gemini stream returned an error.",
          );
        }
        if (chunk.responseId && !output.responseId) {
          output.responseId = chunk.responseId;
        }
        const candidate = chunk.candidates?.[0];
        for (const part of candidate?.content?.parts ?? []) {
          if (part.text !== undefined) {
            const isThinking = part.thought === true;
            if (
              !currentBlock ||
              (isThinking && currentBlock.type !== "thinking") ||
              (!isThinking && currentBlock.type !== "text")
            ) {
              closeCurrentBlock();
              if (isThinking) {
                currentBlock = {
                  type: "thinking",
                  thinking: "",
                  thinkingSignature: undefined,
                };
                output.content.push(currentBlock);
                stream.push({
                  type: "thinking_start",
                  contentIndex: blockIndex(),
                  partial: output,
                });
              } else {
                currentBlock = { type: "text", text: "" };
                output.content.push(currentBlock);
                stream.push({
                  type: "text_start",
                  contentIndex: blockIndex(),
                  partial: output,
                });
              }
            }

            if (currentBlock.type === "thinking") {
              currentBlock.thinking += part.text;
              if (part.thoughtSignature) {
                currentBlock.thinkingSignature = part.thoughtSignature;
              }
              stream.push({
                type: "thinking_delta",
                contentIndex: blockIndex(),
                delta: part.text,
                partial: output,
              });
            } else {
              currentBlock.text += part.text;
              if (part.thoughtSignature) {
                currentBlock.textSignature = part.thoughtSignature;
              }
              stream.push({
                type: "text_delta",
                contentIndex: blockIndex(),
                delta: part.text,
                partial: output,
              });
            }
          }

          if (part.functionCall) {
            closeCurrentBlock();
            const providedId = part.functionCall.id;
            const duplicate =
              !providedId ||
              output.content.some(
                (block) => block.type === "toolCall" && block.id === providedId,
              );
            const toolCallId = duplicate
              ? `${part.functionCall.name}_${Date.now()}_${++toolCallCounter}`
              : providedId;
            const toolCall: ToolCall = {
              type: "toolCall",
              id: toolCallId,
              name: part.functionCall.name || "",
              arguments: part.functionCall.args ?? {},
              ...(part.thoughtSignature
                ? { thoughtSignature: part.thoughtSignature }
                : {}),
            };
            output.content.push(toolCall);
            stream.push({
              type: "toolcall_start",
              contentIndex: blockIndex(),
              partial: output,
            });
            stream.push({
              type: "toolcall_delta",
              contentIndex: blockIndex(),
              delta: JSON.stringify(toolCall.arguments),
              partial: output,
            });
            stream.push({
              type: "toolcall_end",
              contentIndex: blockIndex(),
              toolCall,
              partial: output,
            });
          }
        }

        if (candidate?.finishReason) {
          output.stopReason = mapGeminiFinishReason(candidate.finishReason);
          if (output.content.some((block) => block.type === "toolCall")) {
            output.stopReason = "toolUse";
          }
        }

        if (chunk.usageMetadata) {
          output.usage = {
            input:
              (chunk.usageMetadata.promptTokenCount || 0) -
              (chunk.usageMetadata.cachedContentTokenCount || 0),
            output:
              (chunk.usageMetadata.candidatesTokenCount || 0) +
              (chunk.usageMetadata.thoughtsTokenCount || 0),
            cacheRead: chunk.usageMetadata.cachedContentTokenCount || 0,
            cacheWrite: 0,
            totalTokens: chunk.usageMetadata.totalTokenCount || 0,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          };
          calculateCost(model, output.usage);
        }
      };

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let dataLines: string[] = [];

      const flushFrame = () => {
        if (dataLines.length === 0) return;
        const raw = dataLines.join("\n").trim();
        dataLines = [];
        if (!raw || raw === "[DONE]") return;
        processChunk(JSON.parse(raw) as GeminiSseChunk);
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          if (!line) {
            flushFrame();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).replace(/^ /, ""));
          }
          newline = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        const line = buffer.replace(/\r$/, "");
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
        }
      }
      flushFrame();
      closeCurrentBlock();

      if (options?.signal?.aborted) {
        throw new Error("Request was aborted");
      }
      if (output.stopReason === "aborted" || output.stopReason === "error") {
        throw new Error("Google Gemini stream ended with an error.");
      }

      stream.push({
        type: "done",
        reason: output.stopReason,
        message: output,
      });
      stream.end();
    } catch (error) {
      output.stopReason = options?.signal?.aborted ? "aborted" : "error";
      output.errorMessage =
        error instanceof Error ? error.message : String(error);
      stream.push({
        type: "error",
        reason: output.stopReason,
        error: output,
      });
      stream.end();
    }
  })();

  return stream;
};
