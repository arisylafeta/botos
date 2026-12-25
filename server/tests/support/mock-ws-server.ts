import type { ServerWebSocket } from "bun";

export type MockWsHeaders = Record<string, string | undefined>;

export interface MockWsSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  on(event: "message", handler: (data: string) => void): void;
}

type WsData = {
  headers: MockWsHeaders;
  path: string;
  listeners: Array<(data: string) => void>;
  adapter?: MockWsSocket;
};

export interface MockWsServer {
  port: number;
  url: string;
  clients: Set<MockWsSocket>;
  close(): Promise<void>;
}

/**
 * Lightweight `Bun.serve` WebSocket test double replacing `ws`'s `WebSocketServer` in server tests.
 */
export function startMockWsServer(options?: {
  rejectConnections?: boolean;
  onConnection?: (
    ws: MockWsSocket,
    req: { headers: MockWsHeaders; url: string },
  ) => void;
}): MockWsServer {
  const clients = new Set<MockWsSocket>();
  let closed = false;

  const server = Bun.serve<WsData>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      if (closed || options?.rejectConnections) {
        return new Response("Forbidden", { status: 403 });
      }
      const headers: MockWsHeaders = {};
      req.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      const parsed = new URL(req.url);
      const path = `${parsed.pathname}${parsed.search}`;
      if (
        srv.upgrade(req, {
          data: { headers, path, listeners: [] },
        })
      ) {
        return undefined;
      }
      return new Response("Upgrade required", { status: 426 });
    },
    websocket: {
      open(raw: ServerWebSocket<WsData>) {
        const adapter: MockWsSocket = {
          send(data: string) {
            raw.send(data);
          },
          close(code?: number, reason?: string) {
            raw.close(code, reason);
          },
          terminate() {
            raw.terminate();
          },
          on(event: "message", handler: (data: string) => void) {
            if (event === "message") raw.data.listeners.push(handler);
          },
        };
        raw.data.adapter = adapter;
        clients.add(adapter);
        options?.onConnection?.(adapter, {
          headers: raw.data.headers,
          url: raw.data.path,
        });
      },
      message(raw: ServerWebSocket<WsData>, message: string | Buffer) {
        const text =
          typeof message === "string"
            ? message
            : Buffer.from(message).toString("utf8");
        for (const listener of raw.data.listeners) {
          listener(text);
        }
      },
      close(raw: ServerWebSocket<WsData>) {
        if (raw.data.adapter) clients.delete(raw.data.adapter);
      },
    },
  });

  const port = server.port ?? 0;
  return {
    port,
    url: `ws://127.0.0.1:${port}`,
    clients,
    async close() {
      if (closed) return;
      closed = true;
      for (const client of [...clients]) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      clients.clear();
      server.unref();
      await Promise.race([
        server.stop(true).catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 30)),
      ]);
    },
  };
}
