import { asNonEmptyString, asString, isRecord } from "../shared/json-utils";
import { OpenClawDriverError } from "./crypto";
import {
  defaultCreateWebSocket,
  type HandshakeOutcome,
  type HandshakePairingFailure,
  type HandshakeResult,
  runOpenClawWsHandshake,
  type WebSocketLike,
  type WsEventFrame,
  type WsHandshakeOptions,
} from "./ws-handshake";
import {
  advanceOpenClawCursor,
  handleOpenClawWsEvent,
  type OpenClawWsWatchState,
  recoverOpenClawViaChatHistory,
} from "./ws-rpc";

export {
  advanceOpenClawCursor,
  defaultCreateWebSocket,
  type HandshakeOutcome,
  type HandshakePairingFailure,
  type HandshakeResult,
  handleOpenClawWsEvent,
  type OpenClawWsWatchState,
  recoverOpenClawViaChatHistory,
  type WebSocketLike,
  type WsEventFrame,
};

/**
 * Full-duplex OpenClaw Gateway WebSocket RPC client with V3 Ed25519 challenge-response.
 */
export class OpenClawWsClient {
  private readonly socket: WebSocketLike;
  private readonly pending = new Map<
    string,
    {
      resolve: (payload: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly eventListeners = new Set<(frame: WsEventFrame) => boolean>();
  private readonly closeListeners = new Set<
    (code: number, reason: string) => void
  >();
  private reqCounter = 0;
  private closed = false;
  private closeNotified = false;
  private ready = false;
  private activeWatchers = 0;
  private readonly unclaimedEvents: WsEventFrame[] = [];
  private readonly trackedRunIds = new Set<string>();

  constructor(socket: WebSocketLike) {
    this.socket = socket;
  }

  get isOpen(): boolean {
    return (
      !this.closed && this.ready && this.socket.readyState === WebSocket.OPEN
    );
  }

  incrementWatchers(): void {
    this.activeWatchers += 1;
  }

  decrementWatchers(): void {
    this.activeWatchers = Math.max(0, this.activeWatchers - 1);
  }

  get watcherCount(): number {
    return this.activeWatchers;
  }

  startBufferingRun(runId: string): void {
    this.trackedRunIds.add(runId);
  }

  drainRunBuffer(runId: string, sessionKey: string): WsEventFrame[] {
    this.trackedRunIds.delete(runId);
    if (this.unclaimedEvents.length === 0) return [];
    const matched: WsEventFrame[] = [];
    const remaining: WsEventFrame[] = [];
    for (const frame of this.unclaimedEvents) {
      const fRunId = asNonEmptyString(frame.payload.runId);
      const fSessionKey = asNonEmptyString(frame.payload.sessionKey);
      if (
        (!fRunId || fRunId === runId) &&
        (!fSessionKey || fSessionKey === sessionKey)
      ) {
        matched.push(frame);
      } else {
        remaining.push(frame);
      }
    }
    this.unclaimedEvents.splice(0, this.unclaimedEvents.length, ...remaining);
    return matched;
  }

  hasBufferedRuns(): boolean {
    return this.trackedRunIds.size > 0 || this.unclaimedEvents.length > 0;
  }

  subscribe(listener: (frame: WsEventFrame) => boolean): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onClose(listener: (code: number, reason: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  handshake(opts: WsHandshakeOptions): Promise<HandshakeOutcome> {
    return runOpenClawWsHandshake(this.socket, opts, {
      nextRequestId: () => `req_${++this.reqCounter}`,
      sendRaw: (frame) => this.sendRaw(frame),
      close: (code, reason) => this.close(code, reason),
      onReady: () => {
        this.ready = true;
      },
      onSocketClosed: (code, reason) => this.finalizeClose(code, reason),
      onAppEvent: (eventFrame) => this.dispatchEventFrame(eventFrame),
      onRpcResponse: (id, frame) => this.resolvePendingRpc(id, frame),
    });
  }

  private dispatchEventFrame(eventFrame: WsEventFrame): void {
    const frameRunId = asNonEmptyString(eventFrame.payload.runId);
    const isTrackedPendingRun = Boolean(
      frameRunId && this.trackedRunIds.has(frameRunId),
    );
    let claimed = false;
    for (const listener of this.eventListeners) {
      if (listener(eventFrame)) claimed = true;
    }
    if (isTrackedPendingRun || !claimed) {
      if (this.unclaimedEvents.length >= 256) this.unclaimedEvents.shift();
      this.unclaimedEvents.push(eventFrame);
    }
  }

  private resolvePendingRpc(id: string, frame: Record<string, unknown>): void {
    const waiter = this.pending.get(id);
    if (!waiter) return;
    this.pending.delete(id);
    clearTimeout(waiter.timer);
    if (frame.ok === true) {
      waiter.resolve(isRecord(frame.payload) ? frame.payload : {});
      return;
    }
    const errObj = isRecord(frame.error) ? frame.error : {};
    const msg =
      asNonEmptyString(errObj.message) ??
      asString(frame.error) ??
      "OpenClaw RPC error";
    waiter.reject(
      new OpenClawDriverError(msg, { code: asNonEmptyString(errObj.code) }),
    );
  }

  private finalizeClose(code: number, reason: string): void {
    this.closed = true;
    this.ready = false;

    for (const [id, waiter] of this.pending.entries()) {
      clearTimeout(waiter.timer);
      waiter.reject(
        new OpenClawDriverError(
          `OpenClaw WebSocket closed (code ${code}${reason ? `: ${reason}` : ""}) while waiting for ${id}.`,
          { code: "ws_closed" },
        ),
      );
    }
    this.pending.clear();
    this.unclaimedEvents.length = 0;
    this.trackedRunIds.clear();

    if (!this.closeNotified) {
      this.closeNotified = true;
      const listeners = [...this.closeListeners];
      this.closeListeners.clear();
      this.eventListeners.clear();
      for (const listener of listeners) listener(code, reason);
    }
  }

  request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    if (!this.isOpen) {
      return Promise.reject(
        new OpenClawDriverError("OpenClaw WebSocket is not connected.", {
          code: "ws_not_open",
        }),
      );
    }
    const id = `req_${++this.reqCounter}`;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new OpenClawDriverError(
            `OpenClaw RPC "${method}" timed out after ${timeoutMs}ms.`,
            { code: "rpc_timeout" },
          ),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.sendRaw({ type: "req", id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  close(code = 1000, reason = ""): void {
    const alreadyClosed = this.closed;
    this.closed = true;
    this.ready = false;
    if (!alreadyClosed) {
      try {
        this.socket.close(code, reason);
      } catch {
        // Ignore already-closed socket errors.
      }
    }
    this.finalizeClose(code, reason);
  }

  private sendRaw(frame: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(frame));
  }
}
