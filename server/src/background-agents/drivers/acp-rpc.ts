import type { AcpTransport, JsonRpcMessage } from "./acp-transports";

export const ACP_ERROR_AUTH_REQUIRED = -32000;
export const ACP_ERROR_SESSION_NOT_FOUND = -32002;
export const ACP_ERROR_METHOD_NOT_FOUND = -32601;

export const DEFAULT_ACP_RPC_TIMEOUT_MS = 30_000;

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "AcpRpcError";
    this.code = code;
    this.data = data;
  }
}

export interface AcpAuthMethod {
  id: string;
  name?: string;
  description?: string;
  type?: string;
}

export interface AcpInitializeResult {
  protocolVersion?: number;
  agentInfo?: { name?: string; version?: string; title?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    sessionCapabilities?: {
      list?: unknown;
      resume?: unknown;
      fork?: unknown;
      close?: unknown;
    };
    promptCapabilities?: {
      image?: boolean;
      audio?: boolean;
      embeddedContext?: boolean;
    };
    mcpCapabilities?: {
      http?: boolean;
      sse?: boolean;
    };
    _meta?: Record<string, unknown>;
  };
  authMethods?: AcpAuthMethod[];
}

export interface AcpConfigOption {
  id: string;
  category?: string;
  name?: string;
  currentValue?: string;
  options?: Array<{ value: string; name?: string }>;
}

export interface AcpSessionSetupResult {
  sessionId?: string;
  configOptions?: AcpConfigOption[];
  modes?: {
    currentModeId?: string;
    availableModes?: Array<{ id: string; name?: string }>;
  };
  models?: {
    currentModelId?: string;
    availableModels?: Array<{ modelId?: string; id?: string; name?: string }>;
  };
}

export interface AcpPermissionOption {
  optionId?: string;
  id?: string;
  name?: string;
  label?: string;
  kind?: string;
}

export interface PendingAcpPermission {
  rpcId: string | number;
  options: AcpPermissionOption[];
}

interface PendingRpcRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Bidirectional JSON-RPC 2.0 client over any `AcpTransport` (local stdio,
 * container sandbox exec, desktop outbox, or Streamable HTTP).
 */
export class AcpRpcClient {
  private nextId = 1;
  private readonly pending = new Map<string | number, PendingRpcRequest>();
  private notificationHandler:
    | ((method: string, params: unknown) => void)
    | null = null;
  private requestHandler:
    | ((id: string | number, method: string, params: unknown) => void)
    | null = null;
  private closeHandler:
    | ((info: { code: number | null; stderr?: string }) => void)
    | null = null;
  private readonly unsubs: Array<() => void> = [];
  private closed = false;

  constructor(readonly transport: AcpTransport) {
    this.unsubs.push(
      transport.onMessage((msg) => this.handleMessage(msg)),
      transport.onError((err) => this.handleTransportError(err)),
      transport.onClose((info) => this.handleTransportClose(info)),
    );
  }

  onNotification(handler: (method: string, params: unknown) => void): void {
    this.notificationHandler = handler;
  }

  onServerRequest(
    handler: (id: string | number, method: string, params: unknown) => void,
  ): void {
    this.requestHandler = handler;
  }

  onClose(
    handler: (info: { code: number | null; stderr?: string }) => void,
  ): void {
    this.closeHandler = handler;
  }

  private handleMessage(msg: JsonRpcMessage): void {
    if (typeof msg.method === "string") {
      if (msg.id !== undefined && msg.id !== null) {
        this.requestHandler?.(msg.id, msg.method, msg.params);
      } else {
        this.notificationHandler?.(msg.method, msg.params);
      }
      return;
    }

    if (msg.id !== undefined && msg.id !== null) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(
          new AcpRpcError(msg.error.code, msg.error.message, msg.error.data),
        );
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  private handleTransportError(_err: Error): void {
    // Non-fatal framing errors do not kill active pending RPCs unless the transport closes.
  }

  private handleTransportClose(info: {
    code: number | null;
    stderr?: string;
  }): void {
    if (this.closed) return;
    this.closed = true;
    const detail = info.stderr ? `: ${info.stderr.slice(-400)}` : "";
    const err = new Error(
      `ACP transport closed (code=${String(info.code)})${detail}`,
    );
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
    this.closeHandler?.(info);
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    timeoutMs: number = DEFAULT_ACP_RPC_TIMEOUT_MS,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new Error(`ACP client is closed; cannot invoke ${method}`),
      );
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const entry: PendingRpcRequest = {
        resolve: resolve as (v: unknown) => void,
        reject,
      };
      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        entry.timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(
            new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`),
          );
        }, timeoutMs);
      }
      // Register BEFORE transport.send so sync-response transports (HTTP/Desktop) resolve cleanly.
      this.pending.set(id, entry);

      void this.transport
        .send({ jsonrpc: "2.0", id, method, params })
        .catch((err) => {
          if (!this.pending.delete(id)) return;
          if (entry.timer) clearTimeout(entry.timer);
          reject(err);
        });
    });
  }

  async notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) return;
    await this.transport.send({ jsonrpc: "2.0", method, params });
  }

  async respond(id: string | number, result: unknown): Promise<void> {
    if (this.closed) return;
    await this.transport.send({ jsonrpc: "2.0", id, result });
  }

  async respondError(
    id: string | number,
    code: number,
    message: string,
  ): Promise<void> {
    if (this.closed) return;
    await this.transport.send({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(new Error("ACP client closed"));
    }
    this.pending.clear();
    for (const unsub of this.unsubs) unsub();
    this.unsubs.length = 0;
    await this.transport.close();
  }
}
