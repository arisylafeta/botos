import { describe, expect, test } from "bun:test";
import { createStreamReader } from "../src/shared/agui";

const encode = (text: string) => new TextEncoder().encode(text);

describe("AG-UI WHATWG SSE stream reader", () => {
  test("parses BOM, CRLF/CR/LF split across chunks, comments, multi-line data, and drops unterminated tail", () => {
    const received: Array<Record<string, unknown>> = [];
    const reader = createStreamReader("sse", (event) => received.push(event));

    // Leading UTF-8 BOM + comment + CRLF split across chunks + multi-line data + CR-only terminator + unterminated tail.
    reader.push(encode("\uFEFF: keepalive\r"));
    reader.push(encode('\ndata: {"type":"RUN_STARTED",\r\n'));
    reader.push(encode('data: "threadId":"t1"}\r\n\r'));
    reader.push(
      encode('\nevent: message\nid: 2\ndata: {"type":"RUN_FINISHED"}\r\r'),
    );
    reader.push(encode('data: {"type":"TEXT_MESSAGE_CONTENT"}'));
    reader.end();

    expect(reader.verdict).toBe("agui");
    expect(received).toEqual([
      { type: "RUN_STARTED", threadId: "t1" },
      { type: "RUN_FINISHED" },
    ]);
  });

  test("marks stream as other when an oversized pending frame exceeds MAX_BUFFER", () => {
    const received: Array<Record<string, unknown>> = [];
    const reader = createStreamReader("sse", (event) => received.push(event));

    const big = new Uint8Array(10 * 1024 * 1024 + 64).fill(0x61); // > 10 MiB without newline
    reader.push(big);
    reader.end();

    expect(reader.verdict).toBe("other");
    expect(received).toEqual([]);
  });
});
