import { isRecord } from "../shared/json-utils";

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcMessage {
  jsonrpc?: "2.0";
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface AcpTransportCloseInfo {
  code: number | null;
  stderr?: string;
}

export interface AcpTransport {
  readonly kind:
    | "local_stdio"
    | "sandbox_exec"
    | "desktop_outbox"
    | "remote_http";
  send(message: JsonRpcMessage): Promise<void>;
  onMessage(handler: (message: JsonRpcMessage) => void): () => void;
  onError(handler: (error: Error) => void): () => void;
  onClose(handler: (info: AcpTransportCloseInfo) => void): () => void;
  close(): Promise<void>;
}

export function isJsonRpcLike(value: unknown): value is JsonRpcMessage {
  if (!isRecord(value)) return false;
  return (
    value.jsonrpc === "2.0" ||
    "method" in value ||
    ("id" in value && ("result" in value || "error" in value))
  );
}

export class TransportEmitter {
  protected readonly messageHandlers = new Set<(m: JsonRpcMessage) => void>();
  protected readonly errorHandlers = new Set<(e: Error) => void>();
  protected readonly closeHandlers = new Set<
    (info: AcpTransportCloseInfo) => void
  >();
  protected closed = false;

  onMessage(handler: (message: JsonRpcMessage) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onError(handler: (error: Error) => void): () => void {
    this.errorHandlers.add(handler);
    return () => this.errorHandlers.delete(handler);
  }

  onClose(handler: (info: AcpTransportCloseInfo) => void): () => void {
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  protected emitMessage(msg: JsonRpcMessage): void {
    for (const handler of this.messageHandlers) handler(msg);
  }

  protected emitError(err: Error): void {
    for (const handler of this.errorHandlers) handler(err);
  }

  protected emitClose(info: AcpTransportCloseInfo): void {
    if (this.closed) return;
    this.closed = true;
    for (const handler of this.closeHandlers) handler(info);
  }

  protected emitRpcFailure(
    rpc: JsonRpcMessage,
    code: number,
    message: string,
    err?: Error,
  ): void {
    if (rpc.id !== undefined) {
      this.emitMessage({
        jsonrpc: "2.0",
        id: rpc.id,
        error: { code, message },
      });
    } else {
      this.emitError(err ?? new Error(message));
    }
  }
}
