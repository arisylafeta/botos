import { buildRemoteHeaders, readHttpErrorBody } from "../shared/http-utils";
import { errorMessage, isRecord } from "../shared/json-utils";
import { bindAbortSignal } from "../shared/process-utils";
import { readSseStream } from "../shared/stream-utils";
import type { DriverConnectionContext } from "../types";
import {
  type AcpTransport,
  isJsonRpcLike,
  type JsonRpcMessage,
  TransportEmitter,
} from "./transport-base";

export interface DesktopOutboxTransportOptions {
  connectionId: string;
  sessionId?: string | null;
  runId?: string | null;
  desktopBridge: NonNullable<DriverConnectionContext["desktopBridge"]>;
  commandTtlMs?: number;
  signal?: AbortSignal;
}

function mapRpcMethodToDesktopOp(message: JsonRpcMessage): string {
  if (!message.method) return "permission_reply";
  if (message.method === "initialize" || message.method === "authenticate") {
    return "probe";
  }
  return message.method === "session/cancel" ? "cancel" : "start_run";
}

/**
 * Delegates ACP JSON-RPC frames across the Postgres-backed `desktopBridge` outbox
 * (`background_agent_host_commands`) so desktop sessions survive server restarts.
 */
export class DesktopOutboxTransport
  extends TransportEmitter
  implements AcpTransport
{
  readonly kind = "desktop_outbox" as const;
  private readonly options: DesktopOutboxTransportOptions;
  private readonly controller = new AbortController();
  private readonly abortCleanup?: () => void;

  constructor(options: DesktopOutboxTransportOptions) {
    super();
    this.options = options;
    if (options.signal) {
      this.abortCleanup = bindAbortSignal(options.signal, () => {
        void this.close();
      });
    }
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (this.closed) {
      throw new Error("Cannot send ACP message on closed desktop transport.");
    }
    const rpc: JsonRpcMessage = { jsonrpc: "2.0", ...message };
    const { commandId } = await this.options.desktopBridge.enqueueCommand({
      connectionId: this.options.connectionId,
      sessionId: this.options.sessionId ?? null,
      runId: this.options.runId ?? null,
      op: mapRpcMethodToDesktopOp(rpc),
      payload: { rpc },
      expiresAt: new Date(Date.now() + (this.options.commandTtlMs ?? 60_000)),
    });

    const outcome = await this.options.desktopBridge.awaitCommandResult(
      commandId,
      this.controller.signal,
    );
    if (this.closed) return;

    if (!outcome.ok) {
      this.emitRpcFailure(
        rpc,
        -32000,
        outcome.error ?? "Desktop host command failed",
      );
      return;
    }

    const res = outcome.result;
    if (isRecord(res)) {
      if (Array.isArray(res.events)) {
        for (const ev of res.events) {
          if (isJsonRpcLike(ev)) this.emitMessage(ev);
        }
      }
      if (isJsonRpcLike(res.response)) {
        this.emitMessage(res.response);
        return;
      }
      if (isJsonRpcLike(res)) {
        this.emitMessage(res);
        return;
      }
    }

    if (rpc.id !== undefined && rpc.method) {
      this.emitMessage({ jsonrpc: "2.0", id: rpc.id, result: res ?? {} });
    }
  }

  async close(): Promise<void> {
    this.abortCleanup?.();
    this.controller.abort();
    this.emitClose({ code: 0 });
  }
}

export interface AcpRemoteHttpTransportOptions {
  endpointUrl: string;
  fetchFn?: typeof fetch;
  authToken?: string | null;
  customHeaders?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * Forward-compatible ACP v2 Streamable HTTP transport (JSON-RPC over HTTP POST returning
 * `application/json` or incremental `text/event-stream`, preserving session affinity headers).
 */
export class AcpRemoteHttpTransport
  extends TransportEmitter
  implements AcpTransport
{
  readonly kind = "remote_http" as const;
  private readonly endpointUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly authToken?: string | null;
  private readonly customHeaders: Record<string, string>;
  private readonly activeControllers = new Set<AbortController>();
  private readonly abortCleanup?: () => void;
  private remoteSessionId: string | undefined;

  constructor(options: AcpRemoteHttpTransportOptions) {
    super();
    this.endpointUrl = options.endpointUrl;
    this.fetchFn = options.fetchFn ?? fetch;
    this.authToken = options.authToken;
    this.customHeaders = { ...(options.customHeaders ?? {}) };
    if (options.signal) {
      this.abortCleanup = bindAbortSignal(options.signal, () => {
        void this.close();
      });
    }
  }

  async send(message: JsonRpcMessage): Promise<void> {
    if (this.closed) {
      throw new Error(
        "Cannot send ACP message on closed remote HTTP transport.",
      );
    }
    const rpc: JsonRpcMessage = { jsonrpc: "2.0", ...message };
    const reqController = new AbortController();
    this.activeControllers.add(reqController);

    const headers = buildRemoteHeaders({
      customHeaders: this.customHeaders,
      bearerToken: this.authToken,
      extra: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(this.remoteSessionId
          ? { "Acp-Session-Id": this.remoteSessionId }
          : {}),
      },
    });

    try {
      const response = await this.fetchFn(this.endpointUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(rpc),
        signal: reqController.signal,
      });

      const returnedSession =
        response.headers.get("acp-session-id") ??
        response.headers.get("mcp-session-id");
      if (returnedSession) this.remoteSessionId = returnedSession;

      if (response.status === 202 || response.status === 204) return;

      if (!response.ok) {
        const errText = await readHttpErrorBody(response, 200);
        const summary = `ACP remote HTTP ${response.status}${errText ? `: ${errText}` : ""}`;
        const code =
          response.status === 401 || response.status === 403 ? -32000 : -32001;
        this.emitRpcFailure(rpc, code, summary);
        return;
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream") && response.body) {
        await readSseStream(
          response.body,
          (frame) => {
            if (!frame.data.trim()) return;
            try {
              this.emitMessage(JSON.parse(frame.data) as JsonRpcMessage);
            } catch (error) {
              this.emitError(
                new Error(
                  `Invalid JSON-RPC frame in remote ACP SSE: ${errorMessage(error)}`,
                ),
              );
            }
          },
          reqController.signal,
        );
        return;
      }

      const text = (await response.text()).trim();
      if (!text) return;
      const parsed = JSON.parse(text) as JsonRpcMessage | JsonRpcMessage[];
      for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
        this.emitMessage(item);
      }
    } catch (error) {
      if (reqController.signal.aborted || this.closed) return;
      const err = error instanceof Error ? error : new Error(String(error));
      this.emitRpcFailure(rpc, -32001, err.message, err);
    } finally {
      this.activeControllers.delete(reqController);
    }
  }

  async close(): Promise<void> {
    this.abortCleanup?.();
    for (const ctrl of this.activeControllers) ctrl.abort();
    this.activeControllers.clear();
    this.emitClose({ code: 0 });
  }
}
