/**
 * Native Gemini API Chat Completions request translator (used by desktop OAuth proxy).
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";

export const SIGNATURE_SEPARATOR = "__thought__";

export const googlePartSchema = z
  .object({
    text: z.string().optional(),
    thought: z.boolean().optional(),
    thoughtSignature: z.string().optional(),
    functionCall: z
      .object({
        name: z.string(),
        args: z.record(z.string(), z.unknown()).optional(),
        id: z.string().optional(),
      })
      .optional(),
  })
  .passthrough();

export type GooglePart = z.infer<typeof googlePartSchema>;
type Content = { role: "user" | "model"; parts: GooglePart[] };

const toolCall = z.object({
  id: z.string(),
  function: z.object({ name: z.string(), arguments: z.string() }),
});

const chatSchema = z.object({
  model: z.string().regex(/^(?:models\/)?[a-zA-Z0-9._-]+$/),
  messages: z.array(
    z.object({
      role: z.enum(["system", "developer", "user", "assistant", "tool"]),
      content: z.unknown().optional(),
      tool_calls: z.array(toolCall).optional(),
      tool_call_id: z.string().optional(),
    }),
  ),
  tools: z
    .array(
      z.object({
        type: z.literal("function"),
        function: z.object({
          name: z.string(),
          description: z.string().optional(),
          parameters: z.record(z.string(), z.unknown()).optional(),
        }),
      }),
    )
    .optional(),
  tool_choice: z
    .union([
      z.enum(["auto", "none", "required"]),
      z.object({
        type: z.literal("function"),
        function: z.object({ name: z.string() }),
      }),
    ])
    .optional(),
  stream: z.boolean().optional(),
  stream_options: z
    .object({ include_usage: z.boolean().optional() })
    .optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  max_tokens: z.number().optional(),
  max_completion_tokens: z.number().optional(),
  stop: z
    .union([z.string(), z.array(z.string())])
    .nullable()
    .optional(),
  response_format: z
    .object({
      type: z.string(),
      json_schema: z
        .object({ schema: z.record(z.string(), z.unknown()) })
        .optional(),
    })
    .optional(),
});

function contentParts(value: unknown): GooglePart[] {
  if (value == null) return [];
  if (typeof value === "string") return value ? [{ text: value }] : [];
  return z
    .array(
      z.object({
        type: z.string(),
        text: z.string().optional(),
        image_url: z.object({ url: z.string() }).optional(),
      }),
    )
    .parse(value)
    .map((part) => {
      if (part.type === "text" && part.text !== undefined)
        return { text: part.text };
      if (part.type === "image_url" && part.image_url) {
        const data =
          /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(
            part.image_url.url,
          );
        if (data) return { inlineData: { mimeType: data[1], data: data[2] } };
        const url = new URL(part.image_url.url);
        if (url.protocol !== "https:") throw new Error("Unsupported image URL");
        return { fileData: { fileUri: url.href } };
      }
      throw new Error("Unsupported model content");
    });
}

export function googleRequest(input: unknown) {
  const request = chatSchema.parse(input);
  const contents: Content[] = [];
  const system: GooglePart[] = [];
  const calls = new Map<string, { name: string; id?: string }>();
  for (const message of request.messages) {
    let parts = contentParts(message.content);
    if (message.role === "system" || message.role === "developer") {
      if (parts.some((part) => part.text === undefined))
        throw new Error("System instructions must be text");
      system.push(...parts);
      continue;
    }
    if (message.role === "assistant" && message.tool_calls?.length) {
      const generated = message.tool_calls.map((call) => {
        const args = z
          .record(z.string(), z.unknown())
          .parse(JSON.parse(call.function.arguments));
        const separator = call.id.indexOf(SIGNATURE_SEPARATOR);
        const cleanId = separator < 0 ? call.id : call.id.slice(0, separator);
        const signature =
          separator < 0
            ? undefined
            : call.id.slice(separator + SIGNATURE_SEPARATOR.length);
        const id = /^(?:models\/)?gemini-3/.test(request.model)
          ? cleanId
          : undefined;
        calls.set(call.id, { name: call.function.name, id });
        return {
          functionCall: {
            name: call.function.name,
            args,
            ...(id ? { id } : {}),
          },
          ...(signature ? { thoughtSignature: signature } : {}),
        };
      });
      parts.push(...generated);
    }
    if (message.role === "tool") {
      const call = calls.get(message.tool_call_id ?? "");
      if (!call) throw new Error("Tool result has no matching call");
      const text = parts
        .flatMap((part) => (part.text === undefined ? [] : [part.text]))
        .join("\n");
      const images = parts.filter((part) => part.inlineData !== undefined);
      if (parts.some((part) => part.fileData !== undefined))
        throw new Error("Tool images must use inline data");
      let result: unknown = text;
      try {
        result = JSON.parse(text);
      } catch {
        /* Plain text tool output is valid. */
      }
      parts = [
        {
          functionResponse: {
            ...call,
            response: { result },
            ...(images.length ? { parts: images } : {}),
          },
        },
      ];
    }
    if (!parts.length) continue;
    const role = message.role === "assistant" ? "model" : "user";
    const previous = contents.at(-1);
    if (previous?.role === role) previous.parts.push(...parts);
    else contents.push({ role, parts });
  }
  const generationConfig: Record<string, unknown> = {};
  if (request.temperature !== undefined)
    generationConfig.temperature = request.temperature;
  if (request.top_p !== undefined) generationConfig.topP = request.top_p;
  if (
    request.max_completion_tokens !== undefined ||
    request.max_tokens !== undefined
  ) {
    generationConfig.maxOutputTokens =
      request.max_completion_tokens ?? request.max_tokens;
  }
  if (request.stop) {
    generationConfig.stopSequences =
      typeof request.stop === "string" ? [request.stop] : request.stop;
  }
  if (
    request.response_format?.type === "json_object" ||
    request.response_format?.type === "json_schema"
  ) {
    generationConfig.responseMimeType = "application/json";
    if (request.response_format.json_schema) {
      generationConfig.responseJsonSchema =
        request.response_format.json_schema.schema;
    }
  }
  const choice = request.tool_choice;
  const model = request.model.replace(/^models\//, "");
  return {
    model,
    stream: request.stream === true,
    includeUsage: request.stream_options?.include_usage === true,
    url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:${request.stream ? "streamGenerateContent?alt=sse" : "generateContent"}`,
    body: {
      contents,
      ...(system.length ? { systemInstruction: { parts: system } } : {}),
      ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
      ...(request.tools?.length
        ? {
            tools: [
              {
                functionDeclarations: request.tools.map(({ function: fn }) => ({
                  name: fn.name,
                  ...(fn.description ? { description: fn.description } : {}),
                  ...(fn.parameters
                    ? { parametersJsonSchema: fn.parameters }
                    : {}),
                })),
              },
            ],
          }
        : {}),
      ...(choice
        ? {
            toolConfig: {
              functionCallingConfig:
                typeof choice === "object"
                  ? {
                      mode: "ANY",
                      allowedFunctionNames: [choice.function.name],
                    }
                  : {
                      mode: { auto: "AUTO", none: "NONE", required: "ANY" }[
                        choice
                      ],
                    },
            },
          }
        : {}),
    },
  };
}

export function buildGoogleOutputCalls(parts: GooglePart[]) {
  return parts
    .flatMap((part) =>
      part.functionCall ? [{ part, fn: part.functionCall }] : [],
    )
    .map(({ part, fn }) => ({
      id: `${fn.id ?? `call_${randomUUID().replaceAll("-", "")}`}${part.thoughtSignature ? `${SIGNATURE_SEPARATOR}${part.thoughtSignature}` : ""}`,
      type: "function" as const,
      function: { name: fn.name, arguments: JSON.stringify(fn.args ?? {}) },
    }));
}
