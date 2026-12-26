/**
 * Native Gemini API response & SSE stream translator into OpenAI Chat Completions format.
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  buildGoogleOutputCalls,
  type GooglePart,
  googlePartSchema,
} from "./google-wire";

const nativeResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        index: z.number().optional(),
        content: z
          .object({ parts: z.array(googlePartSchema).optional() })
          .optional(),
        finishReason: z.string().optional(),
      }),
    )
    .optional(),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().optional(),
      candidatesTokenCount: z.number().optional(),
      thoughtsTokenCount: z.number().optional(),
      totalTokenCount: z.number().optional(),
    })
    .optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
});

type NativeResponse = z.infer<typeof nativeResponseSchema>;

function parseNative(value: unknown): NativeResponse {
  if (value && typeof value === "object" && "error" in value) {
    throw new Error("The Google model stream failed.");
  }
  return nativeResponseSchema.parse(value);
}

function usage(metadata: NativeResponse["usageMetadata"]) {
  if (!metadata) return undefined;
  const prompt = metadata.promptTokenCount ?? 0;
  const completion =
    (metadata.candidatesTokenCount ?? 0) + (metadata.thoughtsTokenCount ?? 0);
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: metadata.totalTokenCount ?? prompt + completion,
    completion_tokens_details: {
      reasoning_tokens: metadata.thoughtsTokenCount ?? 0,
    },
  };
}

function finishReason(reason: string | undefined, hasCalls: boolean): string {
  if (reason === "MAX_TOKENS") return "length";
  if (reason && reason !== "STOP") return "content_filter";
  return hasCalls ? "tool_calls" : "stop";
}

/** Transform only successful native responses; the caller handles auth and errors. */
export async function googleResponse(
  response: Response,
  model: string,
  stream: boolean,
  includeUsage = false,
): Promise<Response> {
  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const headers = {
    "content-type": stream ? "text/event-stream" : "application/json",
    "cache-control": "no-store",
  };

  if (!stream) {
    const native = parseNative(await response.json());
    const candidate = native.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const calls = buildGoogleOutputCalls(parts);
    return Response.json(
      {
        id,
        object: "chat.completion",
        created,
        model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content:
                parts
                  .filter((part) => !part.thought)
                  .map((part) => part.text ?? "")
                  .join("") || null,
              ...(calls.length ? { tool_calls: calls } : {}),
              extra_content: { google: { parts } },
            },
            finish_reason: finishReason(
              candidate?.finishReason ?? native.promptFeedback?.blockReason,
              calls.length > 0,
            ),
          },
        ],
        usage: usage(native.usageMetadata),
      },
      { headers },
    );
  }

  if (!response.body) throw new Error("Gemini returned no stream");
  let buffer = "";
  let data: string[] = [];
  const parts: GooglePart[] = [];
  let metadata: NativeResponse["usageMetadata"];
  let reason: string | undefined;
  let began = false;
  let failed = false;
  const encode = new TextEncoder();

  const fail = (controller: TransformStreamDefaultController<Uint8Array>) => {
    if (failed) return;
    failed = true;
    controller.enqueue(
      encode.encode(
        `data: ${JSON.stringify({
          error: {
            message:
              "The Google model stream failed or ended early. Try again.",
            type: "provider_error",
            code: "incomplete_model_stream",
          },
        })}\n\n`,
      ),
    );
  };

  const send = (
    controller: TransformStreamDefaultController<Uint8Array>,
    delta: Record<string, unknown>,
    finish: string | null = null,
  ) => {
    controller.enqueue(
      encode.encode(
        `data: ${JSON.stringify({
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`,
      ),
    );
  };

  const frame = (controller: TransformStreamDefaultController<Uint8Array>) => {
    if (!data.length) return;
    const json = data.join("\n");
    data = [];
    if (json === "[DONE]") return;
    let native: NativeResponse;
    try {
      native = parseNative(JSON.parse(json));
    } catch {
      fail(controller);
      return;
    }
    if (!began) {
      send(controller, { role: "assistant", content: "" });
      began = true;
    }
    const candidate = native.candidates?.[0];
    for (const part of candidate?.content?.parts ?? []) {
      parts.push(part);
      if (part.text && !part.thought) send(controller, { content: part.text });
    }
    metadata = native.usageMetadata ?? metadata;
    reason =
      candidate?.finishReason ?? native.promptFeedback?.blockReason ?? reason;
  };

  const transformed = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(
      new TransformStream<string, Uint8Array>({
        transform(chunk, controller) {
          if (failed) return;
          buffer += chunk;
          let newline = buffer.indexOf("\n");
          while (newline >= 0) {
            const line = buffer.slice(0, newline).replace(/\r$/, "");
            buffer = buffer.slice(newline + 1);
            if (!line) frame(controller);
            else if (line.startsWith("data:")) {
              data.push(line.slice(5).replace(/^ /, ""));
            } else if (!/^(?::|event:|id:|retry:)/.test(line)) {
              fail(controller);
            }
            if (failed) return;
            newline = buffer.indexOf("\n");
          }
        },
        flush(controller) {
          if (failed) return;
          if (buffer.trim() || data.length || !reason) {
            fail(controller);
            return;
          }
          const calls = buildGoogleOutputCalls(parts);
          if (calls.length) {
            send(controller, {
              tool_calls: calls.map((call, index) => ({ index, ...call })),
            });
          }
          send(controller, {}, finishReason(reason, calls.length > 0));
          if (includeUsage && metadata) {
            controller.enqueue(
              encode.encode(
                `data: ${JSON.stringify({
                  id,
                  object: "chat.completion.chunk",
                  created,
                  model,
                  choices: [],
                  usage: usage(metadata),
                })}\n\n`,
              ),
            );
          }
          controller.enqueue(encode.encode("data: [DONE]\n\n"));
        },
      }),
    );

  return new Response(transformed, { headers });
}
