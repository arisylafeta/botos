export interface SseEventFrame {
  event?: string;
  id?: string;
  data: string;
}

/**
 * Incremental Server-Sent Events (SSE) async generator supporting multi-line `data:` blocks,
 * optional `event:` and `id:` fields, CRLF/LF line endings, comments, abort cancellation,
 * and clean EOF flushing.
 */
export async function* iterateSseFrames(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseEventFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let frameEvent: string | undefined;
  let frameId: string | undefined;
  let dataLines: string[] = [];

  const flushFrame = (): SseEventFrame | null => {
    if (dataLines.length === 0) {
      frameEvent = undefined;
      frameId = undefined;
      return null;
    }
    const frame: SseEventFrame = {
      ...(frameEvent !== undefined ? { event: frameEvent } : {}),
      ...(frameId !== undefined ? { id: frameId } : {}),
      data: dataLines.join("\n"),
    };
    frameEvent = undefined;
    frameId = undefined;
    dataLines = [];
    return frame;
  };

  const processLine = (line: string): SseEventFrame | null => {
    if (line === "") {
      return flushFrame();
    }
    if (line.startsWith(":")) {
      return null;
    }
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "data") {
      dataLines.push(value);
    } else if (field === "event") {
      frameEvent = value;
    } else if (field === "id") {
      frameId = value;
    }
    return null;
  };

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        const frame = processLine(line);
        if (frame) yield frame;
        newline = buffer.indexOf("\n");
      }
    }
    const tail = (buffer + decoder.decode()).replace(/\r$/, "");
    if (tail.length > 0) {
      const frame = processLine(tail);
      if (frame) yield frame;
    }
    const finalFrame = flushFrame();
    if (finalFrame) yield finalFrame;
  } finally {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    reader.releaseLock();
  }
}

/**
 * Callback-based SSE stream reader built on `iterateSseFrames`.
 */
export async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (frame: SseEventFrame) => void,
  signal?: AbortSignal,
): Promise<void> {
  for await (const frame of iterateSseFrames(body, signal)) {
    onEvent(frame);
  }
}

export interface ReadStrictLfLinesOptions {
  signal?: AbortSignal;
  /** Suppress stream read errors during subprocess teardown (default: false). */
  ignoreReadErrors?: boolean;
}

/**
 * Strict LF-only (`\n`, 0x0A) line reader for NDJSON/JSONL streams.
 * Strips optional trailing `\r` (0x0D), flushes any trailing EOF line without `\n`,
 * and NEVER splits on Unicode line/paragraph separators (`\u2028` / `\u2029`).
 */
export async function readStrictLfLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
  options: ReadStrictLfLinesOptions = {},
): Promise<void> {
  const { signal, ignoreReadErrors = false } = options;
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        let line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.endsWith("\r")) {
          line = line.slice(0, -1);
        }
        if (line.length > 0) {
          onLine(line);
        }
        nl = buffer.indexOf("\n");
      }
    }
    if (!signal?.aborted) {
      buffer += decoder.decode();
      if (buffer.endsWith("\r")) {
        buffer = buffer.slice(0, -1);
      }
      if (buffer.length > 0) {
        onLine(buffer);
      }
    }
  } catch (error) {
    if (!ignoreReadErrors && !signal?.aborted) {
      throw error;
    }
  } finally {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    reader.releaseLock();
  }
}

export const DEFAULT_MAX_STDERR_BYTES = 16_384;

export function appendBoundedTail(
  current: string,
  chunk: string,
  maxBytes: number = DEFAULT_MAX_STDERR_BYTES,
): string {
  const combined = current + chunk;
  if (combined.length <= maxBytes) return combined;
  return combined.slice(combined.length - maxBytes);
}

/**
 * Drains a text stream (typically subprocess stderr) while keeping memory strictly
 * bounded to the trailing `maxBytes` characters.
 */
export async function readBoundedTextStream(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number = DEFAULT_MAX_STDERR_BYTES,
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let tail = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      tail = appendBoundedTail(
        tail,
        decoder.decode(value, { stream: true }),
        maxBytes,
      );
    }
    tail = appendBoundedTail(tail, decoder.decode(), maxBytes);
  } catch {
    // Ignore stream close races during subprocess teardown.
  } finally {
    reader.releaseLock();
  }
  return tail;
}

/**
 * Writes a single JSON object terminated by LF (`\n`) to a spawned subprocess stdin.
 */
export function writeJsonLineToSubprocess(
  proc: ReturnType<typeof Bun.spawn>,
  payload: Record<string, unknown>,
  label = "Subprocess",
): void {
  const stdin = proc.stdin;
  if (!stdin || typeof stdin === "number") {
    throw new Error(`${label} stdin is not writable`);
  }
  stdin.write(`${JSON.stringify(payload)}\n`);
  void stdin.flush();
}
