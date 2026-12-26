import type { ChatStreamChunk } from "./types";

export const UI_MESSAGE_STREAM_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "text/event-stream",
  "cache-control": "no-cache",
  connection: "keep-alive",
  "x-vercel-ai-ui-message-stream": "v1",
  "x-accel-buffering": "no",
};

const encoder = new TextEncoder();

async function* iterateChunks(
  source: AsyncIterable<ChatStreamChunk> | ReadableStream<ChatStreamChunk>,
): AsyncGenerator<ChatStreamChunk> {
  if ("getReader" in source && typeof source.getReader === "function") {
    const reader = source.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        yield value;
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }
  for await (const chunk of source) yield chunk;
}

export function createUiMessageSseResponse(
  chunks: AsyncIterable<ChatStreamChunk> | ReadableStream<ChatStreamChunk>,
  options?: { status?: number; statusText?: string; headers?: HeadersInit },
): Response {
  const headers = new Headers(UI_MESSAGE_STREAM_HEADERS);
  if (options?.headers) {
    for (const [key, value] of new Headers(options.headers).entries()) {
      headers.set(key, value);
    }
  }
  let iterator: AsyncIterator<ChatStreamChunk> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start() {
      iterator = iterateChunks(chunks);
    },
    async pull(controller) {
      if (!iterator) {
        controller.close();
        return;
      }
      try {
        const next = await iterator.next();
        if (next.done) {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
          return;
        }
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(next.value)}\n\n`),
        );
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await iterator?.return?.();
    },
  });

  return new Response(body, {
    status: options?.status ?? 200,
    statusText: options?.statusText,
    headers,
  });
}
