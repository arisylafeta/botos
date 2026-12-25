#!/usr/bin/env bun
import { fileURLToPath } from "node:url";

/**
 * Lightweight stdio-to-Streamable-HTTP MCP bridge for stdio-only local coding CLIs.
 *
 * Reads newline-delimited JSON-RPC 2.0 MCP frames from stdin and forwards each to
 * `SUPABOTS_CALLBACK_URL` with `Authorization: Bearer <SUPABOTS_CALLBACK_TOKEN>` and
 * `X-Supabots-Run-Assertion: <SUPABOTS_RUN_ASSERTION>`. Supports both `application/json`
 * and `text/event-stream` Streamable HTTP MCP responses while never logging secrets.
 */
export const MCP_STDIO_BRIDGE_PATH = fileURLToPath(import.meta.url);

export interface McpStdioBridgeOptions {
  url?: string;
  token?: string;
  runAssertion?: string;
  fetchFn?: typeof fetch;
  stdin?: ReadableStream<Uint8Array>;
  writeStdout?: (line: string) => void;
}

function writeJsonRpcError(
  writeStdout: (line: string) => void,
  id: unknown,
  code: number,
  message: string,
): void {
  writeStdout(
    `${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`,
  );
}

async function emitSseBodies(
  body: ReadableStream<Uint8Array>,
  writeStdout: (line: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let dataLines: string[] = [];

  const flush = () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join("\n").trim();
    dataLines = [];
    if (payload) {
      writeStdout(`${payload.replace(/\r?\n/g, " ")}\n`);
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx = buffer.indexOf("\n");
      while (idx !== -1) {
        const rawLine = buffer.slice(0, idx).replace(/\r$/, "");
        buffer = buffer.slice(idx + 1);
        if (rawLine === "") {
          flush();
        } else if (rawLine.startsWith("data:")) {
          dataLines.push(rawLine.slice(5).trimStart());
        }
        idx = buffer.indexOf("\n");
      }
    }
    const tail = (buffer + decoder.decode()).replace(/\r$/, "");
    if (tail.startsWith("data:")) dataLines.push(tail.slice(5).trimStart());
    flush();
  } finally {
    reader.releaseLock();
  }
}

export async function runMcpStdioBridge(
  options: McpStdioBridgeOptions = {},
): Promise<void> {
  const url = (options.url ?? process.env.SUPABOTS_CALLBACK_URL ?? "").trim();
  const token = options.token ?? process.env.SUPABOTS_CALLBACK_TOKEN ?? "";
  const runAssertion =
    options.runAssertion ?? process.env.SUPABOTS_RUN_ASSERTION ?? "";

  if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) {
    throw new Error("SUPABOTS_CALLBACK_URL must be an http(s) URL.");
  }

  const fetchImpl = options.fetchFn ?? fetch;
  const stdinStream = options.stdin ?? Bun.stdin.stream();
  const writeStdout =
    options.writeStdout ??
    ((line: string) => {
      process.stdout.write(line);
    });

  let mcpSessionId: string | undefined;
  const inflight = new Set<Promise<void>>();

  const handleLine = async (line: string): Promise<void> => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      writeJsonRpcError(writeStdout, null, -32700, "Invalid JSON-RPC payload");
      return;
    }

    const hasId = Object.hasOwn(parsed, "id");
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (runAssertion) headers["X-Supabots-Run-Assertion"] = runAssertion;
    if (mcpSessionId) headers["Mcp-Session-Id"] = mcpSessionId;

    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: line,
      });

      const returnedSessionId = response.headers.get("mcp-session-id");
      if (returnedSessionId) mcpSessionId = returnedSessionId;

      if (response.status === 202 || response.status === 204) return;
      if (!response.ok) {
        if (hasId) {
          writeJsonRpcError(
            writeStdout,
            parsed.id,
            -32000,
            `MCP callback HTTP ${response.status}`,
          );
        }
        return;
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream") && response.body) {
        await emitSseBodies(response.body, writeStdout);
        return;
      }

      const text = (await response.text()).trim();
      if (text) {
        writeStdout(`${text.replace(/\r?\n/g, " ")}\n`);
      }
    } catch (error) {
      if (hasId) {
        const msg =
          error instanceof Error ? error.message : "MCP bridge network error";
        writeJsonRpcError(writeStdout, parsed.id, -32000, msg);
      }
    }
  };

  const reader = stdinStream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const enqueue = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const job = handleLine(trimmed).finally(() => inflight.delete(job));
    inflight.add(job);
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIdx = buffer.indexOf("\n");
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).replace(/\r$/, "");
        buffer = buffer.slice(newlineIdx + 1);
        enqueue(line);
        newlineIdx = buffer.indexOf("\n");
      }
    }
    const remainder = (buffer + decoder.decode()).replace(/\r$/, "");
    enqueue(remainder);
  } finally {
    reader.releaseLock();
  }

  await Promise.allSettled(inflight);
}

if (import.meta.main) {
  runMcpStdioBridge().catch((err) => {
    const message = err instanceof Error ? err.message : "MCP bridge error";
    process.stderr.write(`supabots-mcp-stdio-bridge: ${message}\n`);
    process.exit(1);
  });
}
