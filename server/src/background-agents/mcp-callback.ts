import type { BgCallbackIngress } from "./callbacks";
import { handleConnectionMcpCall } from "./mcp/connection-handlers";
import {
  createInlineWaitController,
  DEFAULT_INLINE_WAIT_MS,
  DEFAULT_POLL_INTERVAL_MS,
} from "./mcp/inline-wait";
import {
  authFailureResponse,
  type McpHttpResponse,
  resolveJsonRpcCall,
} from "./mcp/jsonrpc";
import {
  CONNECTION_MCP_DESCRIPTORS,
  PostProactiveActionCardSchema,
  SESSION_MCP_DESCRIPTORS,
} from "./mcp/schemas";
import { handleSessionMcpCall } from "./mcp/session-handlers";
import type { BackgroundAgentRuntime } from "./runtime";

export { PostProactiveActionCardSchema };

export type McpCallbackServerDeps = {
  runtime: BackgroundAgentRuntime;
  ingress: BgCallbackIngress;
  /** Postgres URL for dedicated `LISTEN openbot_bg_reply` in blocking `ask_bot` (optional; falls back to polling). */
  databaseUrl?: string;
  /** Override 90s inline wait window (useful in fast concurrency tests). */
  inlineWaitMs?: number;
  /** Override 2s poll backstop interval (useful in fast concurrency tests). */
  pollIntervalMs?: number;
};

export type McpCallbackServer = ReturnType<typeof createMcpCallbackServer>;

export function createMcpCallbackServer(deps: McpCallbackServerDeps) {
  const { runtime, ingress } = deps;
  const inlineWaitMs = deps.inlineWaitMs ?? DEFAULT_INLINE_WAIT_MS;
  const inlineWait = createInlineWaitController({
    runtime,
    databaseUrl: deps.databaseUrl,
    pollIntervalMs: deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
  });

  /** Handles `POST /api/background-agents/mcp/:sessionId` (ephemeral session-locked MCP). */
  async function handleSessionMcp(input: {
    sessionId: string;
    rawBody: string;
    headers: Headers;
    signal?: AbortSignal;
  }): Promise<McpHttpResponse> {
    const auth = await ingress.verifySessionAuth({
      sessionId: input.sessionId,
      rawBody: input.rawBody,
      headers: input.headers,
      channel: "mcp",
      requirePerRunNonceOnly: true,
    });
    if (!auth.ok) return authFailureResponse(auth);

    const envelope = resolveJsonRpcCall({
      rawBody: input.rawBody,
      serverName: "supabots-background-agent-session",
      descriptors: SESSION_MCP_DESCRIPTORS,
    });
    if (envelope.kind === "response") return envelope.response;

    return handleSessionMcpCall(
      { runtime, inlineWaitMs, inlineWait },
      {
        auth,
        id: envelope.id,
        name: envelope.name,
        args: envelope.args,
        signal: input.signal,
      },
    );
  }

  /**
   * Handles `POST /api/background-agents/mcp/connections/:backgroundAgentId`
   * (static Bearer `obot_bga_...` Streamable HTTP MCP for remote Hermes / OpenClaw).
   */
  async function handleConnectionMcp(input: {
    backgroundAgentId: string;
    rawBody: string;
    headers: Headers;
  }): Promise<McpHttpResponse> {
    const auth = await ingress.verifyConnectionAuth({
      backgroundAgentId: input.backgroundAgentId,
      rawBody: input.rawBody,
      headers: input.headers,
      channel: "mcp_connection",
      requireBearerToken: true,
    });
    if (!auth.ok) return authFailureResponse(auth);

    const envelope = resolveJsonRpcCall({
      rawBody: input.rawBody,
      serverName: "supabots-background-agent-connection",
      descriptors: CONNECTION_MCP_DESCRIPTORS,
    });
    if (envelope.kind === "response") return envelope.response;

    return handleConnectionMcpCall(
      { runtime, ingress },
      {
        auth,
        id: envelope.id,
        name: envelope.name,
        args: envelope.args,
      },
    );
  }

  return {
    handleSessionMcp,
    handleConnectionMcp,
    waitForInlineReply: inlineWait.waitForInlineReply,
    close: inlineWait.close,
  };
}
