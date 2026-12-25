import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  createHash,
  createPublicKey,
  verify as verifyCrypto,
} from "node:crypto";
import {
  buildOpenClawHooksConfigSnippet,
  buildOpenClawMcpSnippet,
  buildOpenClawSessionKey,
  buildOpenClawV3SigningPayload,
  createOpenClawGatewayDriver,
  generateOpenClawDeviceIdentity,
} from "../../../src/background-agents/drivers/openclaw-driver";
import type {
  BgAgentEvent,
  DriverConnectionContext,
  DriverStartInput,
} from "../../../src/background-agents/drivers/types";
import { createTestDriverContext, createTestStartInput } from "./test-helpers";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const GATEWAY_TOKEN = "openclaw-gw-token-abcdef123456";
const ISSUED_DEVICE_TOKEN = "openclaw-dev-token-paired-999";

interface WsClientState {
  nonce: string;
  ts: number;
  authenticated: boolean;
}

function verifyWireV3Connect(
  params: Record<string, unknown>,
  expectedNonce: string,
  expectedTs: number,
  expectedToken: string,
): { valid: boolean; deviceId: string } {
  const client = params.client as Record<string, unknown>;
  const device = params.device as Record<string, unknown>;
  const scopes = params.scopes as string[];

  const rawPubKey = Buffer.from(String(device.publicKey), "base64url");
  const expectedDeviceId = createHash("sha256").update(rawPubKey).digest("hex");
  if (device.id !== expectedDeviceId) {
    return { valid: false, deviceId: String(device.id) };
  }
  if (device.signedAt !== expectedTs || device.nonce !== expectedNonce) {
    return { valid: false, deviceId: expectedDeviceId };
  }

  const canonical = buildOpenClawV3SigningPayload({
    deviceId: expectedDeviceId,
    clientId: String(client.id),
    clientMode: String(client.mode),
    role: String(params.role),
    scopes,
    signedAt: Number(device.signedAt),
    token: expectedToken,
    nonce: String(device.nonce),
    platform: String(client.platform),
    deviceFamily: String(client.deviceFamily),
  });

  const spkiDer = Buffer.concat([ED25519_SPKI_PREFIX, rawPubKey]);
  const pubKeyObj = createPublicKey({
    key: spkiDer,
    format: "der",
    type: "spki",
  });
  const sigBuf = Buffer.from(String(device.signature), "base64url");
  const valid = verifyCrypto(
    null,
    Buffer.from(canonical, "utf8"),
    pubKeyObj,
    sigBuf,
  );
  return { valid, deviceId: expectedDeviceId };
}

describe("OpenClawGatewayDriver wire conformance", () => {
  let server: ReturnType<typeof Bun.serve<WsClientState>>;
  let wsBaseUrl = "";
  let httpBaseUrl = "";

  // Test scenario knobs controlled per test
  let mode: "paired" | "unpaired_1008" | "bad_token_1008" = "paired";
  let disconnectAfterDelta = false;
  let immediateEmptyWsClose = false;
  let stallRpcMethod: string | null = null;
  let holdHttpResponsesStream = false;
  let responsesDisabled = false;
  let observedConnectParams: Record<string, unknown>[] = [];
  let observedRpcs: Array<{ method: string; params: Record<string, unknown> }> =
    [];
  let observedHttpRequests: Array<{
    method: string;
    pathname: string;
    headers: Record<string, string>;
    body: unknown;
  }> = [];
  let chatHistoryBySession = new Map<string, Array<Record<string, unknown>>>();

  beforeAll(() => {
    server = Bun.serve<WsClientState>({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req, srv) {
        const url = new URL(req.url);
        if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const upgraded = srv.upgrade(req, {
            data: {
              nonce: `nonce_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`,
              ts: 1737264000000,
              authenticated: false,
            },
          });
          if (upgraded) return undefined;
          return new Response("Upgrade failed", { status: 400 });
        }

        const headersObj: Record<string, string> = {};
        req.headers.forEach((v, k) => {
          headersObj[k.toLowerCase()] = v;
        });

        let body: unknown = null;
        if (req.method === "POST") {
          const text = await req.text();
          body = text ? JSON.parse(text) : null;
        }
        observedHttpRequests.push({
          method: req.method,
          pathname: url.pathname,
          headers: headersObj,
          body,
        });

        if (req.method === "GET" && url.pathname === "/healthz") {
          if (headersObj.authorization !== `Bearer ${GATEWAY_TOKEN}`) {
            return Response.json({ error: "unauthorized" }, { status: 401 });
          }
          return Response.json({ ok: true });
        }

        if (req.method === "GET" && url.pathname === "/v1/models") {
          return Response.json({
            object: "list",
            data: [{ id: "openclaw-main" }],
          });
        }

        if (req.method === "POST" && url.pathname === "/v1/responses") {
          if (responsesDisabled) {
            return Response.json(
              { error: "responses endpoint disabled" },
              { status: 404 },
            );
          }
          if (headersObj.authorization !== `Bearer ${GATEWAY_TOKEN}`) {
            return Response.json({ error: "unauthorized" }, { status: 401 });
          }
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder();
              if (holdHttpResponsesStream) {
                controller.enqueue(
                  enc.encode(
                    `id: 0\nevent: response.created\ndata: ${JSON.stringify({
                      type: "response.created",
                      response: { id: "resp_oc_held", model: "openclaw-main" },
                    })}\n\n`,
                  ),
                );
                // Keep stream open until aborted by disposeConnection / cancelRun
                req.signal.addEventListener(
                  "abort",
                  () => {
                    try {
                      controller.close();
                    } catch {
                      // already closed
                    }
                  },
                  { once: true },
                );
                return;
              }
              const frames = [
                {
                  event: "response.created",
                  data: {
                    type: "response.created",
                    response: { id: "resp_oc_777", model: "openclaw-main" },
                  },
                },
                {
                  event: "response.output_item.added",
                  data: {
                    type: "response.output_item.added",
                    item: {
                      type: "function_call",
                      call_id: "fc_1",
                      name: "read_file",
                    },
                  },
                },
                {
                  event: "response.output_item.done",
                  data: {
                    type: "response.output_item.done",
                    item: {
                      type: "function_call",
                      call_id: "fc_1",
                      name: "read_file",
                      arguments: '{"path":"README.md"}',
                    },
                  },
                },
                {
                  event: "response.output_text.delta",
                  data: {
                    type: "response.output_text.delta",
                    delta: "HTTP fallback ",
                  },
                },
                {
                  event: "response.output_text.delta",
                  data: {
                    type: "response.output_text.delta",
                    delta: "complete!",
                  },
                },
                {
                  event: "response.completed",
                  data: {
                    type: "response.completed",
                    response: {
                      id: "resp_oc_777",
                      model: "openclaw-main",
                      output_text: "HTTP fallback complete!",
                      usage: {
                        input_tokens: 110,
                        output_tokens: 24,
                      },
                    },
                  },
                },
              ];
              for (let i = 0; i < frames.length; i++) {
                const f = frames[i]!;
                controller.enqueue(
                  enc.encode(
                    `id: ${i}\nevent: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`,
                  ),
                );
              }
              controller.enqueue(enc.encode("data: [DONE]\n\n"));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }

        if (req.method === "POST" && url.pathname === "/hooks/agent") {
          if (headersObj.authorization !== `Bearer ${GATEWAY_TOKEN}`) {
            return Response.json({ error: "unauthorized" }, { status: 401 });
          }
          return Response.json(
            { ok: true, runId: "oc_hook_run_88" },
            { status: 202 },
          );
        }

        return Response.json({ error: "not found" }, { status: 404 });
      },
      websocket: {
        open(ws) {
          ws.send(
            JSON.stringify({
              type: "event",
              event: "connect.challenge",
              payload: {
                nonce: ws.data.nonce,
                ts: ws.data.ts,
              },
            }),
          );
        },
        message(ws, message) {
          const frame = JSON.parse(String(message)) as Record<string, unknown>;
          if (frame.type !== "req") return;
          const id = String(frame.id);
          const method = String(frame.method);
          const params = (frame.params ?? {}) as Record<string, unknown>;

          if (method === "connect") {
            observedConnectParams.push(params);
            const auth = (params.auth ?? {}) as Record<string, unknown>;
            const token = String(auth.token ?? auth.deviceToken ?? "");

            const sigCheck = verifyWireV3Connect(
              params,
              ws.data.nonce,
              ws.data.ts,
              token,
            );
            if (!sigCheck.valid) {
              ws.send(
                JSON.stringify({
                  type: "res",
                  id,
                  ok: false,
                  error: {
                    code: "INVALID_SIGNATURE",
                    message: "Ed25519 V3 signature verification failed",
                  },
                }),
              );
              ws.close(1008, "invalid signature");
              return;
            }

            if (mode === "bad_token_1008") {
              ws.close(1008, "UNAUTHORIZED: invalid token");
              return;
            }

            if (mode === "unpaired_1008") {
              ws.send(
                JSON.stringify({
                  type: "event",
                  event: "node.pair.requested",
                  payload: {
                    requestId: "pair_req_42",
                    deviceId: sigCheck.deviceId,
                  },
                }),
              );
              ws.close(1008, "NOT_PAIRED: pairing required");
              return;
            }

            ws.data.authenticated = true;
            ws.send(
              JSON.stringify({
                type: "res",
                id,
                ok: true,
                payload: {
                  type: "hello-ok",
                  protocol: 3,
                  server: { version: "2026.12.0-openclaw" },
                  auth: { deviceToken: ISSUED_DEVICE_TOKEN },
                },
              }),
            );
            if (immediateEmptyWsClose) {
              setTimeout(() => {
                ws.close(1011, "empty immediate close");
              }, 15);
            }
            return;
          }

          observedRpcs.push({ method, params });

          if (stallRpcMethod && method === stallRpcMethod) {
            // Deliberately withhold response to test immediate rejection on disposeConnection()
            return;
          }

          if (method === "chat.send") {
            const sessionKey = String(params.sessionKey);
            const msgText = String(params.message ?? "");

            // Concurrent-run test hooks: Run A stays open; Run B finishes immediately in the same tick!
            if (msgText.includes("__CONCURRENT_RUN_A__")) {
              const runId = "oc_run_A";
              ws.send(
                JSON.stringify({
                  type: "res",
                  id,
                  ok: true,
                  payload: { runId, status: "started" },
                }),
              );
              ws.send(
                JSON.stringify({
                  type: "event",
                  event: "chat",
                  payload: {
                    sessionKey,
                    runId,
                    state: "delta",
                    delta: "Run A running...",
                    ts: 1737264010000,
                  },
                }),
              );
              return;
            }

            if (msgText.includes("__CONCURRENT_RUN_B__")) {
              const runId = "oc_run_B";
              ws.send(
                JSON.stringify({
                  type: "res",
                  id,
                  ok: true,
                  payload: { runId, status: "started" },
                }),
              );
              // Immediately emit Run B's delta & final while Run A is watching and BEFORE Run B attaches!
              ws.send(
                JSON.stringify({
                  type: "event",
                  event: "chat",
                  payload: {
                    sessionKey,
                    runId,
                    state: "delta",
                    delta: "Run B fast output",
                    ts: 1737264011000,
                  },
                }),
              );
              ws.send(
                JSON.stringify({
                  type: "event",
                  event: "chat",
                  payload: {
                    sessionKey,
                    runId,
                    state: "final",
                    text: "Run B fast output",
                    ts: 1737264011100,
                  },
                }),
              );
              return;
            }

            if (msgText.includes("__FINISH_RUN_A__")) {
              ws.send(
                JSON.stringify({
                  type: "res",
                  id,
                  ok: true,
                  payload: { runId: "oc_run_A", status: "ok" },
                }),
              );
              ws.send(
                JSON.stringify({
                  type: "event",
                  event: "chat",
                  payload: {
                    sessionKey,
                    runId: "oc_run_A",
                    state: "final",
                    text: "Run A complete",
                    ts: 1737264012000,
                  },
                }),
              );
              return;
            }

            const runId = "oc_run_500";
            ws.send(
              JSON.stringify({
                type: "res",
                id,
                ok: true,
                payload: { runId, status: "started" },
              }),
            );

            if (disconnectAfterDelta) {
              // Emit one delta then simulate abrupt socket drop; persist final result in chat.history!
              ws.send(
                JSON.stringify({
                  type: "event",
                  event: "chat",
                  payload: {
                    sessionKey,
                    runId,
                    state: "delta",
                    delta: "Partial ",
                    ts: 1737264001000,
                  },
                }),
              );
              chatHistoryBySession.set(sessionKey, [
                {
                  role: "assistant",
                  runId,
                  status: "completed",
                  content: "Partial and recovered from history!",
                  ts: 1737264002000,
                },
              ]);
              setTimeout(() => {
                ws.close(1011, "server restarted");
              }, 15);
              return;
            }

            // Full interactive flow: agent thought + tool + exec.approval -> wait for exec.approval.resolve or chat.abort
            ws.send(
              JSON.stringify({
                type: "event",
                event: "agent",
                payload: {
                  sessionKey,
                  runId,
                  stream: "thinking",
                  data: { delta: "Planning deployment check" },
                  ts: 1737264001000,
                },
              }),
            );
            ws.send(
              JSON.stringify({
                type: "event",
                event: "agent",
                payload: {
                  sessionKey,
                  runId,
                  stream: "tool",
                  data: {
                    toolCallId: "tc_shell_1",
                    name: "exec",
                    phase: "start",
                    args: { command: "git status" },
                  },
                  ts: 1737264001100,
                },
              }),
            );
            ws.send(
              JSON.stringify({
                type: "event",
                event: "exec.approval",
                payload: {
                  id: "exec_apr_77",
                  sessionKey,
                  runId,
                  command: "rm -rf build-cache",
                  cwd: "/workspace/app",
                  ts: 1737264001200,
                },
              }),
            );
            return;
          }

          if (method === "exec.approval.resolve") {
            ws.send(
              JSON.stringify({
                type: "res",
                id,
                ok: true,
                payload: { ok: true },
              }),
            );
            // Complete the run after approval resolution
            ws.send(
              JSON.stringify({
                type: "event",
                event: "chat",
                payload: {
                  sessionKey: "supabots:bot_ops:bgs_oc_1",
                  runId: "oc_run_500",
                  state: "delta",
                  delta: "Cache cleaned.",
                  ts: 1737264001300,
                },
              }),
            );
            ws.send(
              JSON.stringify({
                type: "event",
                event: "chat",
                payload: {
                  sessionKey: "supabots:bot_ops:bgs_oc_1",
                  runId: "oc_run_500",
                  state: "final",
                  text: "Cache cleaned.",
                  usage: { input_tokens: 90, output_tokens: 18 },
                  ts: 1737264001400,
                },
              }),
            );
            return;
          }

          if (method === "chat.abort") {
            ws.send(
              JSON.stringify({
                type: "res",
                id,
                ok: true,
                payload: { aborted: true },
              }),
            );
            ws.send(
              JSON.stringify({
                type: "event",
                event: "chat",
                payload: {
                  sessionKey: String(params.sessionKey),
                  runId: String(params.runId),
                  state: "aborted",
                  reason: "User requested abort",
                  ts: 1737264001500,
                },
              }),
            );
            return;
          }

          if (method === "chat.history") {
            const sessionKey = String(params.sessionKey);
            const msgs = chatHistoryBySession.get(sessionKey) ?? [];
            ws.send(
              JSON.stringify({
                type: "res",
                id,
                ok: true,
                payload: {
                  sessionKey,
                  status: msgs.length > 0 ? "completed" : "running",
                  messages: msgs,
                },
              }),
            );
            return;
          }

          ws.send(
            JSON.stringify({
              type: "res",
              id,
              ok: false,
              error: {
                code: "UNKNOWN_METHOD",
                message: `Unknown method ${method}`,
              },
            }),
          );
        },
      },
    });
    wsBaseUrl = `ws://127.0.0.1:${server.port}`;
    httpBaseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
  });

  function makeWsCtx(
    overrides?: Partial<DriverConnectionContext>,
  ): DriverConnectionContext {
    return createTestDriverContext("openclaw_gateway", {
      connectionId: "bga_openclaw_1",
      slug: "openclaw-remote",
      name: "OpenClaw Remote",
      endpointUrl: wsBaseUrl,
      remoteConfig: { agentId: "main" },
      secrets: { outboundToken: GATEWAY_TOKEN },
      ...overrides,
    });
  }

  function makeStartInput(
    overrides?: Partial<DriverStartInput>,
  ): DriverStartInput {
    return createTestStartInput(
      {
        sessionId: "bgs_oc_1",
        runId: "bgr_oc_1",
        idempotencyKey: "idem_oc_1",
        bot: { id: "bot_ops", name: "Ops Bot" },
        prompt: "Clean build cache and verify deployment health.",
        callbacks: {
          ephemeralToken: "eph_oc_secret",
          runAssertion: "signed_oc_assertion",
        },
        ...overrides,
      },
      "https://supabots.test",
    );
  }

  test("builds deterministic sessionKey with or without caller bot", () => {
    expect(buildOpenClawSessionKey("bgs_123", "bot_alpha")).toBe(
      "supabots:bot_alpha:bgs_123",
    );
    expect(buildOpenClawSessionKey("bgs_123", undefined)).toBe(
      "supabots:bg:bgs_123",
    );
    expect(buildOpenClawSessionKey("bgs_123", "   ")).toBe(
      "supabots:bg:bgs_123",
    );
  });

  test("WS handshake verifies Ed25519 V3 signature strictly with signedAt === ts and caches deviceToken", async () => {
    mode = "paired";
    observedConnectParams = [];
    const identity = generateOpenClawDeviceIdentity();
    const driver = createOpenClawGatewayDriver();
    const ctx = makeWsCtx({
      secrets: {
        outboundToken: GATEWAY_TOKEN,
        devicePrivateKeyPem: identity.privateKeyPem,
      },
    });

    const probe = await driver.probe(ctx);
    expect(probe.ok).toBe(true);
    expect(probe.status).toBe("online");
    expect(probe.version).toBe("2026.12.0-openclaw");
    expect(probe.capabilities.interactivePermissions).toBe(true);
    expect(driver.getCachedDeviceToken(ctx.connectionId)).toBe(
      ISSUED_DEVICE_TOKEN,
    );

    expect(observedConnectParams.length).toBe(1);
    const device = observedConnectParams[0]!.device as Record<string, unknown>;
    expect(device.id).toBe(identity.deviceId);
    expect(device.publicKey).toBe(identity.publicKeyBase64Url);
    expect(device.signedAt).toBe(1737264000000);

    // Subsequent probe (also exercising custom createWebSocket factory) includes cached deviceToken
    let wsFactoryCalled = false;
    const probe2 = await driver.probe({
      ...ctx,
      createWebSocket: (url) => {
        wsFactoryCalled = true;
        return new WebSocket(url);
      },
    });
    expect(probe2.ok).toBe(true);
    expect(wsFactoryCalled).toBe(true);
    const secondAuth = observedConnectParams[1]!.auth as Record<
      string,
      unknown
    >;
    expect(secondAuth.deviceToken).toBe(ISSUED_DEVICE_TOKEN);

    await driver.disposeConnection(ctx.connectionId);
  });

  test("WS close 1008 pairing required surfaces pending_pairing with pairingRequestId and exact approve command", async () => {
    mode = "unpaired_1008";
    const driver = createOpenClawGatewayDriver();
    const probe = await driver.probe(makeWsCtx());

    expect(probe.ok).toBe(false);
    expect(probe.status).toBe("pending_pairing");
    expect(probe.pairingRequestId).toBe("pair_req_42");
    expect(probe.authInstructions).toContain(
      "openclaw devices approve pair_req_42",
    );

    // Explicit auth failure on 1008 surfaces as needs_auth, not pending_pairing
    mode = "bad_token_1008";
    const authFail = await driver.probe(makeWsCtx());
    expect(authFail.ok).toBe(false);
    expect(authFail.status).toBe("needs_auth");
  });

  test("WS full lifecycle: chat.send, streaming agent/chat/exec.approval, exec.approval.resolve, and chat.abort", async () => {
    mode = "paired";
    disconnectAfterDelta = false;
    observedRpcs = [];
    const driver = createOpenClawGatewayDriver();
    const ctx = makeWsCtx();
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(ctx, makeStartInput(), (e) =>
      events.push(e),
    );
    expect(handle).toEqual({
      externalSessionId: "supabots:bot_ops:bgs_oc_1",
      externalRunId: "oc_run_500",
      attachRequired: true,
    });

    // Verify chat.send included deterministic sessionKey and Bot identity envelope
    const sendCall = observedRpcs.find((r) => r.method === "chat.send");
    expect(sendCall).toBeDefined();
    expect(sendCall!.params.sessionKey).toBe("supabots:bot_ops:bgs_oc_1");
    expect(sendCall!.params.idempotencyKey).toBe("idem_oc_1");
    expect(String(sendCall!.params.message)).toContain("Ops Bot");
    expect(String(sendCall!.params.message)).toContain("bot_ops");

    // Watch stream; when exec.approval arrives, resolve it via exec.approval.resolve!
    let resolvedApproval = false;
    await driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_oc_1",
        runId: "bgr_oc_1",
        externalSessionId: handle.externalSessionId,
        externalRunId: handle.externalRunId,
      },
      (e) => {
        events.push(e);
        if (e.type === "permission.requested" && !resolvedApproval) {
          resolvedApproval = true;
          void driver.resolvePermission(ctx, handle, e.requestId, {
            decision: "allow_once",
          });
        }
      },
      new AbortController().signal,
    );

    expect(
      events.some(
        (e) =>
          e.type === "text.delta" &&
          e.channel === "thought" &&
          e.delta === "Planning deployment check",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "tool.activity" &&
          e.callId === "tc_shell_1" &&
          e.phase === "started",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "permission.requested" &&
          e.requestId === "exec_apr_77" &&
          e.command === "rm -rf build-cache",
      ),
    ).toBe(true);
    expect(
      observedRpcs.some(
        (r) =>
          r.method === "exec.approval.resolve" &&
          r.params.id === "exec_apr_77" &&
          r.params.decision === "allow-once",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "Cache cleaned.",
      ),
    ).toBe(true);

    // Also verify steerRun in WS mode dispatches chat.send on the sessionKey
    observedRpcs = [];
    await driver.steerRun(ctx, handle, "Prioritize staging logs first.");
    expect(
      observedRpcs.some(
        (r) =>
          r.method === "chat.send" &&
          r.params.sessionKey === handle.externalSessionId &&
          r.params.message === "Prioritize staging logs first.",
      ),
    ).toBe(true);

    // Also test chat.abort -> run.terminal cancelled
    observedRpcs = [];
    const abortEvents: BgAgentEvent[] = [];
    const handle2 = await driver.startOrResumeRun(ctx, makeStartInput(), (e) =>
      abortEvents.push(e),
    );
    let aborted = false;
    await driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_oc_1",
        runId: "bgr_oc_1",
        externalSessionId: handle2.externalSessionId,
        externalRunId: handle2.externalRunId,
      },
      (e) => {
        abortEvents.push(e);
        if (e.type === "permission.requested" && !aborted) {
          aborted = true;
          void driver.cancelRun(ctx, handle2);
        }
      },
      new AbortController().signal,
    );
    expect(
      observedRpcs.some(
        (r) =>
          r.method === "chat.abort" &&
          r.params.sessionKey === handle2.externalSessionId &&
          r.params.runId === handle2.externalRunId,
      ),
    ).toBe(true);
    expect(
      abortEvents.some(
        (e) => e.type === "run.terminal" && e.outcome === "cancelled",
      ),
    ).toBe(true);

    await driver.disposeConnection(ctx.connectionId);
  });

  test("reattachWatch recovers missed completion via chat.history after WS disconnect", async () => {
    mode = "paired";
    disconnectAfterDelta = true;
    observedRpcs = [];
    chatHistoryBySession = new Map();

    const driver = createOpenClawGatewayDriver({
      reconnectDelayMs: 15,
      maxReconnectAttempts: 3,
    });
    const ctx = makeWsCtx({ connectionId: "bga_openclaw_recovery" });
    const events: BgAgentEvent[] = [];

    const handle = await driver.startOrResumeRun(ctx, makeStartInput(), (e) =>
      events.push(e),
    );

    await driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_oc_1",
        runId: "bgr_oc_1",
        externalSessionId: handle.externalSessionId,
        externalRunId: handle.externalRunId,
      },
      (e) => events.push(e),
      new AbortController().signal,
    );

    expect(
      observedRpcs.some(
        (r) =>
          r.method === "chat.history" &&
          r.params.sessionKey === "supabots:bot_ops:bgs_oc_1",
      ),
    ).toBe(true);

    const terminal = events.find(
      (e): e is Extract<BgAgentEvent, { type: "run.terminal" }> =>
        e.type === "run.terminal",
    );
    expect(terminal).toMatchObject({
      outcome: "completed",
      summary: "Partial and recovered from history!",
    });

    // Also test cold-replica reattachWatch on a brand-new driver instance
    const replicaDriver = createOpenClawGatewayDriver();
    const replicaEvents: BgAgentEvent[] = [];
    await replicaDriver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_oc_1",
        runId: "bgr_oc_1",
        externalSessionId: handle.externalSessionId,
        externalRunId: handle.externalRunId,
        cursor: "1737264001000",
      },
      (e) => replicaEvents.push(e),
      new AbortController().signal,
    );
    expect(
      replicaEvents.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "Partial and recovered from history!",
      ),
    ).toBe(true);

    await driver.disposeConnection(ctx.connectionId);
    await replicaDriver.disposeConnection(ctx.connectionId);
  });

  test("zero-pairing HTTP fallback: POST /v1/responses SSE and POST /hooks/agent", async () => {
    responsesDisabled = false;
    observedHttpRequests = [];
    const driver = createOpenClawGatewayDriver();

    // httpFallbackOnly converts ws:// -> http:// automatically and uses ctx.fetchFn
    let customFetchHits = 0;
    const wrappedFetch = (async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      customFetchHits += 1;
      return fetch(input, init);
    }) as typeof fetch;

    const httpCtx = makeWsCtx({
      endpointUrl: wsBaseUrl,
      remoteConfig: { agentId: "main", httpFallbackOnly: true },
      fetchFn: wrappedFetch,
    });

    const probe = await driver.probe(httpCtx);
    expect(probe.ok).toBe(true);
    expect(probe.status).toBe("online");
    expect(probe.capabilities.models).toEqual([
      { id: "openclaw-main", label: "openclaw-main" },
    ]);
    expect(customFetchHits).toBe(2);

    const events: BgAgentEvent[] = [];
    const handle = await driver.startOrResumeRun(
      httpCtx,
      makeStartInput(),
      (e) => events.push(e),
    );
    expect(handle).toMatchObject({
      externalSessionId: "supabots:bot_ops:bgs_oc_1",
      externalRunId: "resp_oc_777",
      attachRequired: false,
    });

    const respReq = observedHttpRequests.find(
      (r) => r.pathname === "/v1/responses",
    );
    expect(respReq).toBeDefined();
    expect(respReq!.headers.authorization).toBe(`Bearer ${GATEWAY_TOKEN}`);
    expect(respReq!.headers["x-openclaw-agent-id"]).toBe("main");
    expect(respReq!.headers["x-openclaw-session-key"]).toBe(
      "supabots:bot_ops:bgs_oc_1",
    );

    const streamedText = events
      .filter(
        (e): e is Extract<BgAgentEvent, { type: "text.delta" }> =>
          e.type === "text.delta",
      )
      .map((e) => e.delta)
      .join("");
    expect(streamedText).toBe("HTTP fallback complete!");
    expect(
      events.some(
        (e) =>
          e.type === "tool.activity" &&
          e.callId === "fc_1" &&
          e.phase === "completed",
      ),
    ).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "HTTP fallback complete!",
      ),
    ).toBe(true);

    // Reserved agentId prefix rejected
    await expect(
      driver.startOrResumeRun(
        makeWsCtx({
          endpointUrl: httpBaseUrl,
          remoteConfig: { agentId: "subagent:evil" },
        }),
        makeStartInput(),
        () => {},
      ),
    ).rejects.toThrow(/reserved prefix/i);

    // POST /hooks/agent fallback when /v1/responses returns 404
    responsesDisabled = true;
    observedHttpRequests = [];
    const hookEvents: BgAgentEvent[] = [];
    const hookHandle = await driver.startOrResumeRun(
      makeWsCtx({
        endpointUrl: httpBaseUrl,
        remoteConfig: { agentId: "main" },
      }),
      makeStartInput({ bot: undefined }),
      (e) => hookEvents.push(e),
    );
    expect(hookHandle).toEqual({
      externalSessionId: "supabots:bg:bgs_oc_1",
      externalRunId: "oc_hook_run_88",
      attachRequired: false,
    });
    const hookReq = observedHttpRequests.find(
      (r) => r.pathname === "/hooks/agent",
    );
    expect(hookReq).toBeDefined();
    expect(hookReq!.headers["idempotency-key"]).toBe("idem_oc_1");
    expect(hookReq!.body).toMatchObject({
      agentId: "main",
      sessionKey: "supabots:bg:bgs_oc_1",
      wakeMode: "now",
      deliver: false,
    });

    // Direct /hooks/agent endpoint skips /v1/responses completely
    observedHttpRequests = [];
    const directHookHandle = await driver.startOrResumeRun(
      makeWsCtx({
        endpointUrl: `${httpBaseUrl}/hooks/agent`,
        remoteConfig: { agentId: "main" },
      }),
      makeStartInput(),
      () => {},
    );
    expect(directHookHandle).toEqual({
      externalSessionId: "supabots:bot_ops:bgs_oc_1",
      externalRunId: "oc_hook_run_88",
      attachRequired: false,
    });
    expect(observedHttpRequests.map((r) => r.pathname)).toEqual([
      "/hooks/agent",
    ]);

    // Interactive exec.approval.resolve clearly fails in HTTP-only mode
    await expect(
      driver.resolvePermission(
        httpCtx,
        {
          externalSessionId: "supabots:bot_ops:bgs_oc_1",
          externalRunId: "resp_oc_777",
        },
        "exec_apr_1",
        { decision: "allow_once" },
      ),
    ).rejects.toThrow(/WebSocket mode/i);
  });

  test("buildOpenClawMcpSnippet always includes mandatory transport: streamable-http", () => {
    const snippet = buildOpenClawMcpSnippet({
      mcpUrl:
        "https://supabots.example/api/background-agents/mcp/connections/bga_2",
      callbackToken: "obot_bga_secret",
    });

    expect(snippet.config.mcp.servers.supabots!.transport).toBe(
      "streamable-http",
    );
    expect(snippet.json).toContain('"transport": "streamable-http"');
    expect(snippet.cliCommand).toContain('"transport":"streamable-http"');
    expect(snippet.cliCommand).toContain(
      "openclaw mcp doctor supabots --probe",
    );

    const hooksSnippet = buildOpenClawHooksConfigSnippet();
    expect(hooksSnippet).toContain('"allowRequestSessionKey": true');
    expect(hooksSnippet).toContain('"supabots:"');
  });

  test("concurrent runs on one shared connection buffer Run B frames even while Run A is actively watching", async () => {
    mode = "paired";
    disconnectAfterDelta = false;
    immediateEmptyWsClose = false;
    const driver = createOpenClawGatewayDriver();
    const ctx = makeWsCtx({ connectionId: "bga_openclaw_concurrent" });

    const eventsA: BgAgentEvent[] = [];
    const eventsB: BgAgentEvent[] = [];

    const handleA = await driver.startOrResumeRun(
      ctx,
      makeStartInput({
        sessionId: "bgs_conc_A",
        runId: "bgr_conc_A",
        prompt: "__CONCURRENT_RUN_A__",
      }),
      (e) => eventsA.push(e),
    );

    // Start actively watching Run A on the shared WS
    const watchAPromise = driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_conc_A",
        runId: "bgr_conc_A",
        externalSessionId: handleA.externalSessionId,
        externalRunId: handleA.externalRunId,
      },
      (e) => eventsA.push(e),
      new AbortController().signal,
    );

    // Give Run A's watcher a tick to attach and receive its initial delta
    await new Promise((r) => setTimeout(r, 25));

    // Start Run B on the SAME connectionId while Run A's watcher is active.
    // The mock server emits Run B's delta + final immediately BEFORE Run B calls reattachWatch!
    const handleB = await driver.startOrResumeRun(
      ctx,
      makeStartInput({
        sessionId: "bgs_conc_B",
        runId: "bgr_conc_B",
        prompt: "__CONCURRENT_RUN_B__",
      }),
      (e) => eventsB.push(e),
    );

    // Give frames time to arrive on the live WS while Run B has not attached yet
    await new Promise((r) => setTimeout(r, 25));

    // Now Run B attaches reattachWatch: must drain buffered frames and settle without hanging!
    await driver.reattachWatch(
      ctx,
      {
        sessionId: "bgs_conc_B",
        runId: "bgr_conc_B",
        externalSessionId: handleB.externalSessionId,
        externalRunId: handleB.externalRunId,
      },
      (e) => eventsB.push(e),
      new AbortController().signal,
    );

    expect(
      eventsB.some(
        (e) => e.type === "text.delta" && e.delta === "Run B fast output",
      ),
    ).toBe(true);
    expect(
      eventsB.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "Run B fast output",
      ),
    ).toBe(true);

    // Run A must still be alive on the same WS and finish cleanly
    await driver.steerRun(ctx, handleA, "__FINISH_RUN_A__");
    await watchAPromise;

    expect(
      eventsA.some(
        (e) =>
          e.type === "run.terminal" &&
          e.outcome === "completed" &&
          e.summary === "Run A complete",
      ),
    ).toBe(true);

    await driver.disposeConnection(ctx.connectionId);
  });

  test("reattachWatch terminates cleanly at maxReconnectAttempts on repeated immediate empty WS closes", async () => {
    mode = "paired";
    disconnectAfterDelta = false;
    immediateEmptyWsClose = true;
    observedConnectParams = [];
    chatHistoryBySession = new Map();

    const driver = createOpenClawGatewayDriver({
      reconnectDelayMs: 5,
      maxReconnectAttempts: 2,
    });
    const ctx = makeWsCtx({ connectionId: "bga_openclaw_empty_eof" });

    try {
      await expect(
        driver.reattachWatch(
          ctx,
          {
            sessionId: "bgs_empty_ws",
            runId: "bgr_empty_ws",
            externalSessionId: "supabots:bg:bgs_empty_ws",
            externalRunId: "oc_run_never_settles",
          },
          () => {},
          new AbortController().signal,
        ),
      ).rejects.toThrow(/disconnected before run/i);

      // 1 initial attempt + 2 reconnect attempts = 3 handshakes, no infinite oscillation
      expect(observedConnectParams.length).toBe(3);
    } finally {
      immediateEmptyWsClose = false;
      await driver.disposeConnection(ctx.connectionId);
    }
  });

  test("disposeConnection rejects in-flight WS RPCs immediately, aborts connection-scoped HTTP streams, and strips case-insensitive custom authorization", async () => {
    mode = "paired";
    disconnectAfterDelta = false;
    immediateEmptyWsClose = false;
    responsesDisabled = false;

    const driver = createOpenClawGatewayDriver({ rpcTimeoutMs: 10_000 });
    const wsCtx = makeWsCtx({ connectionId: "bga_openclaw_dispose_ws" });

    // 1. Open live WS via startOrResumeRun (Run A stays open), then fire a stalled RPC and call disposeConnection
    const handleA = await driver.startOrResumeRun(
      wsCtx,
      makeStartInput({
        sessionId: "bgs_disp_ws",
        runId: "bgr_disp_ws",
        prompt: "__CONCURRENT_RUN_A__",
      }),
      () => {},
    );

    stallRpcMethod = "chat.abort";
    try {
      const startedAt = Date.now();
      const cancelPromise = driver.cancelRun(wsCtx, handleA);
      // Dispose shortly after sending stalled RPC; must reject promptly (not wait 10s rpcTimeoutMs)
      setTimeout(() => {
        void driver.disposeConnection(wsCtx.connectionId);
      }, 20);
      await expect(cancelPromise).rejects.toThrow(/WebSocket closed/i);
      expect(Date.now() - startedAt).toBeLessThan(2_000);
    } finally {
      stallRpcMethod = null;
    }

    // 2. Active HTTP /v1/responses stream is aborted by disposeConnection(connectionId)
    holdHttpResponsesStream = true;
    observedHttpRequests = [];
    const httpCtx = makeWsCtx({
      connectionId: "bga_openclaw_dispose_http",
      endpointUrl: httpBaseUrl,
      remoteConfig: {
        agentId: "main",
        httpFallbackOnly: true,
        customHeaders: {
          authorization: "Bearer spoofed-lowercase",
          "X-Custom-Tag": "ok",
        },
      },
    });
    const httpEvents: BgAgentEvent[] = [];
    try {
      const httpRunPromise = driver.startOrResumeRun(
        httpCtx,
        makeStartInput({ sessionId: "bgs_disp_http", runId: "bgr_disp_http" }),
        (e) => httpEvents.push(e),
      );
      setTimeout(() => {
        void driver.disposeConnection(httpCtx.connectionId);
      }, 40);
      await httpRunPromise;
      expect(
        httpEvents.some(
          (e) => e.type === "run.terminal" && e.outcome === "cancelled",
        ),
      ).toBe(true);
      const req = observedHttpRequests.find(
        (r) => r.pathname === "/v1/responses",
      );
      expect(req).toBeDefined();
      expect(req!.headers.authorization).toBe(`Bearer ${GATEWAY_TOKEN}`);
      expect(req!.headers["x-custom-tag"]).toBe("ok");
    } finally {
      holdHttpResponsesStream = false;
    }
  });

  test("does not double-wrap [SupaBots Background Context] across WS chat.send and HTTP /v1/responses", async () => {
    mode = "paired";
    disconnectAfterDelta = false;
    immediateEmptyWsClose = false;
    responsesDisabled = false;
    observedRpcs = [];
    observedHttpRequests = [];

    const preWrappedInstructions = [
      "[SupaBots Background Context]",
      "- Run ID: bgr_oc_1",
      "- Pre-wrapped runtime context",
    ].join("\n");

    const driver = createOpenClawGatewayDriver();
    const wsCtx = makeWsCtx({ connectionId: "bga_openclaw_no_double_ws" });
    try {
      await driver.startOrResumeRun(
        wsCtx,
        makeStartInput({
          instructions: preWrappedInstructions,
          prompt: "Verify single context block",
        }),
        () => {},
      );
      const chatSend = observedRpcs.find((r) => r.method === "chat.send");
      expect(chatSend).toBeDefined();
      const wsMessage = String(chatSend!.params.message ?? "");
      expect(wsMessage.match(/\[SupaBots Background Context\]/g)).toHaveLength(
        1,
      );
      expect(wsMessage).toContain("Verify single context block");
    } finally {
      await driver.disposeConnection(wsCtx.connectionId);
    }

    const httpCtx = makeWsCtx({
      connectionId: "bga_openclaw_no_double_http",
      endpointUrl: httpBaseUrl,
      remoteConfig: { agentId: "main", httpFallbackOnly: true },
    });
    await driver.startOrResumeRun(
      httpCtx,
      makeStartInput({
        instructions: preWrappedInstructions,
        prompt: "Verify HTTP single context block",
      }),
      () => {},
    );
    const respReq = observedHttpRequests.find(
      (r) => r.pathname === "/v1/responses",
    );
    expect(respReq).toBeDefined();
    const respBody = respReq!.body as Record<string, unknown>;
    const httpInstructions = String(respBody?.instructions ?? "");
    const httpInput = String(respBody?.input ?? "");
    expect(
      httpInstructions.match(/\[SupaBots Background Context\]/g),
    ).toHaveLength(1);
    expect(httpInput).toBe("Verify HTTP single context block");
  });
});
