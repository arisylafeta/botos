import { JsonRpcRequestSchema } from "./schemas";

export type JsonRpcId = string | number | null | undefined;

export type McpHttpResponse = {
  status: number;
  body: Record<string, unknown>;
  retryAfterSec?: number;
};

export type ResolvedJsonRpcEnvelope =
  | { kind: "response"; response: McpHttpResponse }
  | { kind: "call"; id: JsonRpcId; name: string; args: unknown };

export function jsonRpcResult(
  id: JsonRpcId,
  result: unknown,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

export function jsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export function mcpTextContent(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: typeof payload === "string" ? payload : JSON.stringify(payload),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

export function mcpOkReply(id: JsonRpcId, payload: unknown): McpHttpResponse {
  return { status: 200, body: jsonRpcResult(id, mcpTextContent(payload)) };
}

export function mcpErrorReply(
  id: JsonRpcId,
  payload: unknown,
): McpHttpResponse {
  return {
    status: 200,
    body: jsonRpcResult(id, mcpTextContent(payload, true)),
  };
}

export function authFailureResponse(auth: {
  status: number;
  error: string;
  retryAfterSec?: number;
}): McpHttpResponse {
  return {
    status: auth.status,
    body: { error: auth.error },
    ...(auth.retryAfterSec ? { retryAfterSec: auth.retryAfterSec } : {}),
  };
}

/**
 * Parses and dispatches standard MCP JSON-RPC 2.0 lifecycle methods (`initialize`, `ping`,
 * `notifications/initialized`, `tools/list`), returning `{ kind: "call" }` for `tools/call`.
 */
export function resolveJsonRpcCall(input: {
  rawBody: string;
  serverName: string;
  descriptors: readonly unknown[];
}): ResolvedJsonRpcEnvelope {
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(input.rawBody);
  } catch {
    return {
      kind: "response",
      response: {
        status: 400,
        body: jsonRpcError(null, -32700, "Parse error: invalid JSON."),
      },
    };
  }

  const rpc = JsonRpcRequestSchema.safeParse(rawJson);
  if (!rpc.success) {
    return {
      kind: "response",
      response: {
        status: 400,
        body: jsonRpcError(null, -32600, "Invalid JSON-RPC 2.0 request."),
      },
    };
  }

  const { id, method, params = {} } = rpc.data;

  if (method === "initialize") {
    return {
      kind: "response",
      response: {
        status: 200,
        body: jsonRpcResult(id, {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: input.serverName, version: "1.0.0" },
        }),
      },
    };
  }
  if (method === "notifications/initialized" || method === "ping") {
    return {
      kind: "response",
      response: { status: 200, body: jsonRpcResult(id, {}) },
    };
  }
  if (method === "tools/list") {
    return {
      kind: "response",
      response: {
        status: 200,
        body: jsonRpcResult(id, { tools: input.descriptors }),
      },
    };
  }
  if (method !== "tools/call") {
    return {
      kind: "response",
      response: {
        status: 200,
        body: jsonRpcError(id, -32601, `Method "${method}" not found.`),
      },
    };
  }

  return {
    kind: "call",
    id,
    name: typeof params.name === "string" ? params.name : "",
    args: params.arguments ?? {},
  };
}
