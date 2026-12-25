import { afterEach, describe, expect, test } from "bun:test";
import { MCP_STDIO_BRIDGE_PATH } from "../../../src/background-agents/drivers/mcp-stdio-bridge";

describe("mcp-stdio-bridge", () => {
  let server: ReturnType<typeof Bun.serve> | null = null;

  afterEach(() => {
    server?.stop(true);
    server = null;
  });

  test("bridges stdio JSON-RPC to Streamable HTTP (JSON, SSE, 202, session ID, and auth headers)", async () => {
    const receivedRequests: Array<{
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as Record<string, unknown>;
        const headers: Record<string, string> = {};
        req.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
        receivedRequests.push({ headers, body });

        if (body.method === "initialize") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: body.id,
              result: {
                protocolVersion: "2025-11-25",
                serverInfo: { name: "supabots-mcp" },
              },
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "Mcp-Session-Id": "mcp-sess-42",
              },
            },
          );
        }

        if (body.method === "notifications/initialized") {
          return new Response(null, { status: 202 });
        }

        if (body.method === "tools/call") {
          const sse = [
            `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progress: 50 } })}`,
            "",
            `data: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "delivered" }] } })}`,
            "",
          ].join("\n");
          return new Response(sse, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }

        if (body.method === "fail/me") {
          return new Response("upstream failure", { status: 500 });
        }

        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }),
          {
            headers: { "Content-Type": "application/json" },
          },
        );
      },
    });

    const proc = Bun.spawn([process.execPath, MCP_STDIO_BRIDGE_PATH], {
      env: {
        PATH: process.env.PATH ?? "",
        SUPABOTS_CALLBACK_URL: `http://127.0.0.1:${server.port}/api/background-agents/mcp/bgs_1`,
        SUPABOTS_CALLBACK_TOKEN: "ephemeral-token-xyz",
        SUPABOTS_RUN_ASSERTION: "signed-assertion-abc",
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });

    const sendLine = async (line: string) => {
      proc.stdin.write(`${line}\n`);
      await proc.stdin.flush();
    };

    // Wait briefly between initialize and tools/call so Mcp-Session-Id is captured deterministically.
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const readNextJson = async (): Promise<Record<string, unknown>> => {
      while (true) {
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) return JSON.parse(line) as Record<string, unknown>;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("Bridge stdout closed unexpectedly");
        buf += decoder.decode(value, { stream: true });
      }
    };

    await sendLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {},
      }),
    );
    const initResp = await readNextJson();
    expect(initResp.id).toBe(1);
    expect((initResp.result as Record<string, unknown>).protocolVersion).toBe(
      "2025-11-25",
    );

    await sendLine(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    );
    await sendLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "deliver_result", arguments: { summary: "done" } },
      }),
    );

    const sseNotif = await readNextJson();
    expect(sseNotif.method).toBe("notifications/progress");
    const sseResult = await readNextJson();
    expect(sseResult.id).toBe(2);

    await sendLine(
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "fail/me" }),
    );
    const errResp = await readNextJson();
    expect(errResp.id).toBe(3);
    expect((errResp.error as Record<string, unknown>).code).toBe(-32000);
    expect(JSON.stringify(errResp)).not.toContain("ephemeral-token-xyz");
    expect(JSON.stringify(errResp)).not.toContain("signed-assertion-abc");

    await sendLine("{not-json");
    const parseErr = await readNextJson();
    expect((parseErr.error as Record<string, unknown>).code).toBe(-32700);

    reader.releaseLock();
    proc.stdin.end();
    const exitCode = await proc.exited;
    expect(exitCode).toBe(0);

    expect(receivedRequests.length).toBeGreaterThanOrEqual(4);
    expect(receivedRequests[0].headers.authorization).toBe(
      "Bearer ephemeral-token-xyz",
    );
    expect(receivedRequests[0].headers["x-supabots-run-assertion"]).toBe(
      "signed-assertion-abc",
    );

    const toolsCallReq = receivedRequests.find(
      (r) => r.body.method === "tools/call",
    );
    expect(toolsCallReq?.headers["mcp-session-id"]).toBe("mcp-sess-42");
  });
});
