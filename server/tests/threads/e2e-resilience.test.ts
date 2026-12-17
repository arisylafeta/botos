import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { BaseEvent, RunAgentInput } from "@ag-ui/client";
import type { Socket, TCPSocketListener } from "bun";
import postgres from "postgres";
import { tap } from "rxjs";
import { createActorAgentResolver } from "../../src/agents/agent-resolver";
import { createAgentFetch } from "../../src/agents/endpoint";
import { type DeploymentConfig, loadConfig } from "../../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../../src/copilot";
import { PiAgUiAgent } from "../../src/runtime";
import { type Started, startEmbeddedThreads } from "../../src/threads";
import { testEnvironment } from "../support/environment";
import { databaseUrl, frameQueue, type PhoenixFrame } from "./harness";

/**
 * Ticket #7 — end-to-end resilience on real Postgres (`TEST_DATABASE_URL`).
 *
 * The server's own boot path, not a test double of it: `loadConfig()` with zero `COPILOTKIT_*` and
 * zero `INTELLIGENCE_*` variables resolves the embedded engine, `startEmbeddedThreads()` opens it on
 * the default `intelligence_lite` schema, and `mountCopilotRuntime()` runs the built-in Bot on the
 * native `PiAgUiAgent` against a loopback OpenAI-compatible model whose behaviour each test picks
 * through the prompt (stream normally, stream slowly, or break the stream mid-way).
 *
 * The runs it makes go through the real thread lock: the runtime acquires it on the embedded engine,
 * which stores it in `intelligence_lite.locks`. Every assertion about "the lock is released" reads
 * that table directly.
 *
 * Rows this suite writes to `intelligence_lite` use a per-run id prefix and are deleted afterwards.
 */

const SCHEMA = "intelligence_lite";
const TAG = `t7-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const AGENT_ID = "general-assistant";
const USER_ID = `person-${TAG}`;

type Frame = PhoenixFrame;
type AgUiPayload = {
  type?: string;
  runId?: string;
  delta?: string;
  message?: string;
  code?: string;
};

const scrubbedEnv = new Map<string, string | undefined>();
let sql: postgres.Sql;
let model: TCPSocketListener<ModelSocket>;
let config: DeploymentConfig;
let threads: Started;
let runtime: ReturnType<typeof mountCopilotRuntime>;
let server: ReturnType<typeof Bun.serve>;
const busyReports: Array<{ threadId: string; busy: boolean }> = [];
/** Every event each `PiAgUiAgent` run emitted, by runId — what the agent said before the runtime relayed it. */
const piEvents = new Map<string, BaseEvent[]>();
const originalPiRun = PiAgUiAgent.prototype.run;
const modelRequests: string[] = [];
/** One entry per model call: how many chunks went out, and whether the client hung up first. */
const modelStreams: Array<{ prompt: string; sent: number; cutOff: boolean }> =
  [];

// ---------------------------------------------------------------------------------------------
// A loopback OpenAI-compatible model. The last user message chooses the behaviour:
//   "SLOW:<n>"  → n chunks of "tick " every 40ms (honours client disconnect)
//   "EXPLODE"   → two chunks, then the TCP stream is torn down mid-response
//   anything else → "Hello again." at once
// ---------------------------------------------------------------------------------------------

function chunk(content: string): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-e2e",
    object: "chat.completion.chunk",
    created: 1,
    model: "gpt-test",
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  })}\n\n`;
}

const STOP = `data: ${JSON.stringify({
  id: "chatcmpl-e2e",
  object: "chat.completion.chunk",
  created: 1,
  model: "gpt-test",
  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
})}\n\ndata: [DONE]\n\n`;

function lastUserText(body: unknown): string {
  const messages = (
    body as { messages?: Array<{ role: string; content: unknown }> }
  ).messages;
  const users = (messages ?? []).filter((message) => message.role === "user");
  const content = users.at(-1)?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((part) => (part as { text?: string }).text ?? "")
      .join("");
  return "";
}

type ModelSocket = { buffer: Buffer; answered: boolean; closed: boolean };

/**
 * Raw TCP rather than `Bun.serve`, on purpose: `Bun.serve` turns an errored response stream into a
 * clean chunked EOF, which a client cannot tell from a finished answer. A real upstream failure is a
 * connection torn down mid-body, and only a raw socket can do that (`socket.terminate()`).
 */
function startModel() {
  return Bun.listen<ModelSocket>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = {
          buffer: Buffer.alloc(0),
          answered: false,
          closed: false,
        };
      },
      close(socket) {
        socket.data.closed = true;
      },
      error(socket) {
        socket.data.closed = true;
      },
      data(socket, received) {
        const state = socket.data;
        if (state.answered) return;
        state.buffer = Buffer.concat([state.buffer, received]);
        const headerEnd = state.buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) return;
        const head = state.buffer.subarray(0, headerEnd).toString("latin1");
        const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
        const body = state.buffer.subarray(headerEnd + 4);
        if (body.length < length) return;
        state.answered = true;
        void answer(socket, head, body.subarray(0, length).toString("utf8"));
      },
    },
  });
}

async function answer(
  socket: Socket<ModelSocket>,
  head: string,
  body: string,
): Promise<void> {
  const requestLine = head.split("\r\n")[0] ?? "";
  if (!/^POST \S*\/chat\/completions /.test(requestLine)) {
    socket.write(
      "HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
    );
    socket.end();
    return;
  }
  const prompt = lastUserText(JSON.parse(body));
  modelRequests.push(prompt);
  const stream = { prompt, sent: 0, cutOff: false };
  modelStreams.push(stream);
  socket.write(
    "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n",
  );
  const send = (text: string) => {
    if (socket.data.closed) {
      stream.cutOff = true;
      return false;
    }
    socket.write(`${Buffer.byteLength(text).toString(16)}\r\n${text}\r\n`);
    stream.sent++;
    return true;
  };
  const finish = () => {
    if (!send(STOP)) return;
    socket.write("0\r\n\r\n");
    socket.end();
  };

  const slow = prompt.match(/SLOW:(\d+)/);
  if (slow) {
    for (let i = 0; i < Number(slow[1]); i++) {
      if (!send(chunk("tick "))) return;
      await Bun.sleep(40);
    }
    finish();
    return;
  }
  if (prompt.includes("EXPLODE")) {
    send(chunk("partial "));
    send(chunk("answer "));
    await Bun.sleep(60);
    // No terminating chunk, no finish_reason: the connection just dies mid-response.
    socket.terminate();
    return;
  }
  send(chunk("Hello again."));
  finish();
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** The production minimum environment, with every `COPILOTKIT_*`, `INTELLIGENCE_*` and `CPK_*` removed. */
function zeroCloudEnvironment(): Record<string, string | undefined> {
  const env = testEnvironment({ DATABASE_URL: databaseUrl() });
  for (const name of Object.keys(env)) {
    if (/^(COPILOTKIT_|INTELLIGENCE_|CPK_)/.test(name)) delete env[name];
  }
  return env;
}

function scrubProcessEnv(): void {
  for (const name of Object.keys(process.env)) {
    if (
      /^(COPILOTKIT_|INTELLIGENCE_|CPK_)/.test(name) ||
      /^(ANTHROPIC_|CLAUDE_CODE_|GOOGLE_API_KEY|GEMINI_|OPENAI_|OPENROUTER_|OLLAMA_)/.test(
        name,
      ) ||
      [
        "BOTOS_RUNTIME",
        "PICKED_HARNESS_URL",
        "BOTOS_PROVIDER",
        "BOT_PROVIDER",
        "BOTOS_MODEL",
        "BOT_MODEL",
      ].includes(name)
    ) {
      scrubbedEnv.set(name, process.env[name]);
      delete process.env[name];
    }
  }
}

function restoreProcessEnv(): void {
  delete process.env.OPENAI_BASE_URL;
  for (const [name, value] of scrubbedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", () => reject(new Error("socket failed")), {
      once: true,
    });
  });
}

function payloadOf(frame: Frame): AgUiPayload | undefined {
  return frame[3] === "ag_ui_event" &&
    typeof frame[4] === "object" &&
    frame[4] !== null
    ? (frame[4] as AgUiPayload)
    : undefined;
}

const isTerminal = (frame: Frame) => {
  const type = payloadOf(frame)?.type;
  return type === "RUN_FINISHED" || type === "RUN_ERROR";
};

/** A browser's view of one run: POST /run, then join the thread socket with the join token. */
class Turn {
  readonly frames: Frame[] = [];
  private constructor(
    readonly threadId: string,
    readonly runId: string,
    private readonly ws: WebSocket,
    private readonly queue: ReturnType<typeof frameQueue>,
  ) {}

  static async start(threadId: string, prompt: string): Promise<Turn> {
    const runId = `run-${crypto.randomUUID()}`;
    const response = await fetch(
      `http://127.0.0.1:${server.port}/api/copilotkit/agent/${AGENT_ID}/run`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          threadId,
          runId,
          state: {},
          messages: [
            ...(await historyOf(threadId)),
            { id: `ask-${crypto.randomUUID()}`, role: "user", content: prompt },
          ],
          tools: [],
          context: [],
          forwardedProps: {},
        } satisfies RunAgentInput),
      },
    );
    if (response.status !== 200) {
      throw new Error(
        `run on ${threadId} was refused with ${response.status}: ${await response.text()}`,
      );
    }
    const started = (await response.json()) as {
      joinToken: string;
      runId: string;
    };
    const ws = await connect(
      `${threads.wsUrl}/client/websocket?vsn=2.0.0&join_token=${started.joinToken}`,
    );
    const queue = frameQueue(ws);
    ws.send(JSON.stringify(["1", "1", `thread:${threadId}`, "phx_join", {}]));
    return new Turn(threadId, started.runId, ws, queue);
  }

  /**
   * This run's frames only. Joining a thread replays its earlier runs' events first, so a frame from
   * a previous run on the same thread (its RUN_ERROR, say) must never be read as this run's.
   */
  private mine(frame: Frame): boolean {
    return payloadOf(frame)?.runId === this.runId;
  }

  until(done: (frame: Frame) => boolean, timeoutMs = 20_000) {
    return this.untilAny((frame) => this.mine(frame) && done(frame), timeoutMs);
  }

  private async untilAny(done: (frame: Frame) => boolean, timeoutMs: number) {
    const existing = this.frames.find(done);
    if (existing) return existing;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const frame = await this.queue.next(Math.max(1, deadline - Date.now()));
      this.frames.push(frame);
      if (done(frame)) return frame;
    }
    throw new Error(`timed out on ${this.threadId}`);
  }

  untilText() {
    return this.until(
      (frame) => payloadOf(frame)?.type === "TEXT_MESSAGE_CONTENT",
    );
  }

  async terminal(): Promise<AgUiPayload> {
    return payloadOf(await this.until(isTerminal)) as AgUiPayload;
  }

  async stop(): Promise<void> {
    this.ws.send(
      JSON.stringify([
        "1",
        "2",
        `thread:${this.threadId}`,
        "stop_run",
        { run_id: this.runId },
      ]),
    );
    const ack = await this.untilAny(
      (frame) => frame[3] === "phx_reply" && frame[1] === "2",
      20_000,
    );
    expect(ack[4]).toMatchObject({ status: "ok" });
  }

  ownFrames(): Frame[] {
    return this.frames.filter((frame) => this.mine(frame));
  }

  text(): string {
    return this.ownFrames()
      .map(payloadOf)
      .filter((payload) => payload?.type === "TEXT_MESSAGE_CONTENT")
      .map((payload) => payload?.delta ?? "")
      .join("");
  }

  close() {
    this.ws.close();
  }
}

async function historyOf(
  threadId: string,
): Promise<Array<{ id: string; role: "user" | "assistant"; content: string }>> {
  const response = await fetch(
    `${threads.url}/api/threads/${threadId}/messages?userId=${USER_ID}`,
    { headers: { authorization: `Bearer ${threads.apiKey}` } },
  );
  if (response.status === 404) return [];
  const body = (await response.json()) as {
    messages?: Array<{ id: string; role: string; content: unknown }>;
  };
  return (body.messages ?? [])
    .filter(
      (message) =>
        (message.role === "user" || message.role === "assistant") &&
        typeof message.content === "string",
    )
    .map((message) => ({
      id: message.id,
      role: message.role as "user" | "assistant",
      content: message.content as string,
    }));
}

/**
 * The thread's history once it holds `count` messages. The runner acknowledges the terminal event to
 * the browser socket a moment before the projected messages are committed, so this polls briefly.
 */
async function persistedHistory(threadId: string, count: number) {
  let history = await historyOf(threadId);
  await eventually(async () => {
    history = await historyOf(threadId);
    return history.length >= count;
  }, 5_000);
  return history;
}

/** What `tests/support/network-guard.ts` (the test preload) refused to let out of the process. */
const refusalLog = globalThis as { openbotTestNetworkRefusals?: string[] };
function networkRefusals(): string[] {
  return refusalLog.openbotTestNetworkRefusals ?? [];
}

const TELEMETRY_HOST = "telemetry.copilotkit.ai";
function nonTelemetryRefusals(): string[] {
  return networkRefusals().filter((target) => !target.includes(TELEMETRY_HOST));
}

/** Locks that still block a new run on this thread: not completed and not expired. */
async function activeLocks(threadId: string) {
  return sql<{ run_id: string }[]>`
    SELECT run_id FROM ${sql(SCHEMA)}.locks
    WHERE thread_id = ${threadId} AND completed = false AND expires_at > now()
  `;
}

async function eventually(
  check: () => Promise<boolean>,
  timeoutMs: number,
): Promise<number> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await check()) return Date.now() - started;
    await Bun.sleep(20);
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

async function startThreadsEngine(port?: number): Promise<Started> {
  const { intelligence } = config.runtime;
  if (!intelligence.embedded) throw new Error("expected the embedded engine");
  return startEmbeddedThreads({
    databaseUrl: config.databaseUrl,
    apiKey: intelligence.apiKey,
    ...(intelligence.embeddedSchema
      ? { schema: intelligence.embeddedSchema }
      : {}),
    port: port ?? intelligence.embeddedPort ?? 0,
  });
}

// ---------------------------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------------------------

beforeAll(async () => {
  scrubProcessEnv();
  // Observe, never alter: record what each Pi run emitted so a test can tell the agent's own terminal
  // event apart from what CopilotKit's runner relays to the browser.
  PiAgUiAgent.prototype.run = function (
    this: PiAgUiAgent,
    input: RunAgentInput,
  ) {
    const log: BaseEvent[] = [];
    piEvents.set(input.runId, log);
    return originalPiRun
      .call(this, input)
      .pipe(tap((event) => log.push(event)));
  };
  model = startModel();
  // Read by the Pi resolver for the OpenAI provider: the model call goes to the loopback mock.
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${model.port}/v1`;
  sql = postgres(databaseUrl(), { max: 2, onnotice: () => {} });
  refusalLog.openbotTestNetworkRefusals = [];
});

afterAll(async () => {
  PiAgUiAgent.prototype.run = originalPiRun;
  server?.stop(true);
  await threads?.close().catch(() => {});
  model?.stop(true);
  if (sql) {
    await sql`
      DELETE FROM ${sql(SCHEMA)}.threads WHERE id LIKE ${`%${TAG}%`}
    `.catch(() => {});
    await sql`
      DELETE FROM ${sql(SCHEMA)}.join_tokens WHERE user_id = ${USER_ID}
    `.catch(() => {});
    await sql.end({ timeout: 5 });
  }
  restoreProcessEnv();
});

// ---------------------------------------------------------------------------------------------
// 1. Zero-cloud boot
// ---------------------------------------------------------------------------------------------

describe("zero-cloud boot", () => {
  test("loadConfig() with no COPILOTKIT_* / INTELLIGENCE_* resolves the embedded engine, and a persisted multi-turn chat runs on it", async () => {
    const env = zeroCloudEnvironment();
    expect(
      Object.keys(env).filter((name) =>
        /^(COPILOTKIT_|INTELLIGENCE_|CPK_)/.test(name),
      ),
    ).toEqual([]);
    expect(
      Object.keys(process.env).filter((name) =>
        /^(COPILOTKIT_|INTELLIGENCE_|CPK_)/.test(name),
      ),
    ).toEqual([]);

    config = loadConfig(env);
    const { intelligence } = config.runtime;
    expect(intelligence.embedded).toBe(true);
    expect(intelligence.embeddedSchema).toBe(SCHEMA);
    expect(intelligence.apiUrl.startsWith("http://127.0.0.1:")).toBe(true);
    expect(intelligence.gatewayWsUrl.startsWith("ws://127.0.0.1:")).toBe(true);
    expect(intelligence.licenseToken).toBeUndefined();
    // An internal bearer is generated, never borrowed from a cloud account.
    expect(intelligence.apiKey).toMatch(/^[0-9a-f]{64}$/);

    threads = await startThreadsEngine();
    expect(threads.url.startsWith("http://127.0.0.1:")).toBe(true);
    // The same wiring server/src/index.ts does after the engine is listening.
    config.runtime.intelligence.apiUrl = threads.url;
    config.runtime.intelligence.gatewayWsUrl = threads.wsUrl;

    const migrated = await sql<{ id: string }[]>`
      SELECT id FROM ${sql(SCHEMA)}.schema_migrations
    `;
    expect(migrated.map((row) => row.id)).toContain("001_init");

    const builtIn = registeredAgentFromRow({
      id: AGENT_ID,
      name: "General Assistant",
      type: "built_in",
      configuration: { systemPrompt: "Be helpful." },
      title: "Everyday Work",
      roleDescription: "Help with everyday work.",
    });
    if (!builtIn) throw new Error("the built-in Bot did not parse");
    const resolver = createActorAgentResolver({
      model: { provider: "openai", defaultModel: "gpt-test" },
      loadAgents: async () => [builtIn],
      resolveModelApiKey: async () => "test-model-key",
      agentFetch: createAgentFetch({ allowPrivateHosts: true }),
    });
    // The built-in Bot runs on the native Pi runtime, not a CopilotKit model wrapper.
    expect(
      await resolver.resolveAgentForActor(
        { id: USER_ID, role: "user" },
        AGENT_ID,
      ),
    ).toBeInstanceOf(PiAgUiAgent);

    runtime = mountCopilotRuntime(
      config,
      resolver,
      async () => ({ id: USER_ID, name: "Person" }),
      async () => ({ id: USER_ID, role: "user" }),
      { onRunBusy: (report) => busyReports.push(report) },
    );
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => runtime.handler.fetch(request),
    });

    const threadId = `boot-${TAG}`;
    const first = await Turn.start(threadId, "Say hello.");
    expect((await first.terminal()).type).toBe("RUN_FINISHED");
    expect(first.text()).toBe("Hello again.");
    first.close();

    const second = await Turn.start(threadId, "And again.");
    expect((await second.terminal()).type).toBe("RUN_FINISHED");
    second.close();

    const history = await persistedHistory(threadId, 4);
    expect(history.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(history[1]?.content).toBe("Hello again.");
    // The second model call saw the first turn: history came back out of Postgres.
    expect(modelRequests.at(-1)).toBe("And again.");
    expect(await activeLocks(threadId)).toHaveLength(0);

    // Nothing in the boot or the turns tried to reach a cloud service, apart from the CopilotKit
    // telemetry beacon pinned as a known defect in the next test.
    expect(nonTelemetryRefusals()).toEqual([]);
  }, 60_000);

  /**
   * KNOWN DEFECT (found by this suite, #7): with zero `COPILOTKIT_*` variables, the mounted CopilotKit
   * runtime enables its telemetry and POSTs to https://telemetry.copilotkit.ai/ingest on every run
   * (the test network guard refuses it). That is a call to a proprietary cloud service, against
   * PRINCIPLES.md §1. The fix belongs in the server's boot (turn the runtime's telemetry off by
   * default rather than requiring `COPILOTKIT_TELEMETRY_DISABLED=true`).
   *
   * `test.failing`: passes while the beacon is still sent, and fails once it stops — then make it `test`.
   */
  test.failing("a zero-cloud boot sends nothing to CopilotKit telemetry", () => {
    expect(
      networkRefusals().filter((target) => target.includes(TELEMETRY_HOST)),
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// 2. intelligence_lite schema continuity
// ---------------------------------------------------------------------------------------------

describe("intelligence_lite schema continuity", () => {
  test("pre-existing threads, messages and events survive an engine restart byte-for-byte", async () => {
    const legacyThread = `legacy-${TAG}`;
    await sql`
      INSERT INTO ${sql(SCHEMA)}.threads (id, user_id, agent_id, name, created_at, updated_at, last_run_at)
      VALUES (${legacyThread}, ${USER_ID}, ${AGENT_ID}, 'Before the upgrade',
              '2025-01-02T03:04:05Z', '2025-01-02T03:05:00Z', '2025-01-02T03:05:00Z')
    `;
    await sql`
      INSERT INTO ${sql(SCHEMA)}.messages (thread_id, id, role, content, position)
      VALUES
        (${legacyThread}, 'legacy-user-1', 'user', ${sql.json("What did we decide?")}, 0),
        (${legacyThread}, 'legacy-assistant-1', 'assistant', ${sql.json("We picked Postgres.")}, 1)
    `;
    await sql`
      INSERT INTO ${sql(SCHEMA)}.events (thread_id, run_id, event_id, seq, type, payload)
      VALUES (${legacyThread}, 'legacy-run', 'legacy-event-1', 0, 'RUN_FINISHED',
              ${sql.json({ type: "RUN_FINISHED", threadId: legacyThread, runId: "legacy-run" })})
    `;

    const snapshot = async () => ({
      threads: await sql`
        SELECT to_jsonb(t) AS row FROM ${sql(SCHEMA)}.threads t
        WHERE id IN (${legacyThread}, ${`boot-${TAG}`}) ORDER BY id
      `,
      messages: await sql`
        SELECT to_jsonb(m) AS row FROM ${sql(SCHEMA)}.messages m
        WHERE thread_id IN (${legacyThread}, ${`boot-${TAG}`}) ORDER BY thread_id, position
      `,
      events: await sql`
        SELECT to_jsonb(e) AS row FROM ${sql(SCHEMA)}.events e
        WHERE thread_id IN (${legacyThread}, ${`boot-${TAG}`}) ORDER BY id
      `,
      migrations: await sql`
        SELECT id, applied_at FROM ${sql(SCHEMA)}.schema_migrations ORDER BY id
      `,
    });
    const before = await snapshot();
    expect(before.messages.length).toBeGreaterThanOrEqual(6);

    // Restart the engine on the same port, so the already-mounted runtime keeps working.
    const port = threads.port;
    await threads.close();
    threads = await startThreadsEngine(port);
    expect(threads.port).toBe(port);
    // And once more, to prove the migration is idempotent rather than lucky once.
    await threads.close();
    threads = await startThreadsEngine(port);

    const after = await snapshot();
    expect(after).toEqual(before);
    expect(
      after.migrations.filter((row) => row.id === "001_init"),
    ).toHaveLength(1);

    // The restarted engine serves the legacy data over its own REST contract.
    expect(await historyOf(legacyThread)).toEqual([
      { id: "legacy-user-1", role: "user", content: "What did we decide?" },
      {
        id: "legacy-assistant-1",
        role: "assistant",
        content: "We picked Postgres.",
      },
    ]);

    // And a new turn continues the legacy thread through the mounted runtime.
    const turn = await Turn.start(legacyThread, "Remind me.");
    expect((await turn.terminal()).type).toBe("RUN_FINISHED");
    turn.close();
    const continued = await persistedHistory(legacyThread, 4);
    expect(continued.slice(0, 2).map((message) => message.id)).toEqual([
      "legacy-user-1",
      "legacy-assistant-1",
    ]);
    expect(continued.at(-1)?.content).toBe("Hello again.");
  }, 60_000);
});

// ---------------------------------------------------------------------------------------------
// 3. Mid-stream abort & stream error
// ---------------------------------------------------------------------------------------------

describe("aborted and failed Pi turns never wedge a thread", () => {
  test("a mid-stream stop aborts the Pi run and its upstream model call, ends in one terminal event, releases the lock at once, and the next turn on the same thread succeeds", async () => {
    const threadId = `abort-${TAG}`;
    const turn = await Turn.start(threadId, "SLOW:200");
    await turn.untilText();
    expect((await activeLocks(threadId)).map((row) => row.run_id)).toEqual([
      turn.runId,
    ]);

    const stopAt = Date.now();
    await turn.stop();
    const terminal = await turn.terminal();
    /*
     * What the browser sees for a person's stop is decided by CopilotKit's Intelligence runner: it
     * calls `abortRun()` on the Pi agent (which unsubscribes it), drops agent events from then on, and
     * closes the run itself with `finalizeRunEvents({ stopRequested })` — a RUN_FINISHED. So the Pi
     * agent's own RUN_ERROR/ABORTED has no subscriber left here; the test below that drives the agent
     * directly proves it is emitted. What must hold here: exactly one terminal event, the Pi run never
     * claimed to have finished, and the abort reached the upstream model connection.
     */
    expect(terminal.type).toBe("RUN_FINISHED");
    expect(turn.ownFrames().filter(isTerminal)).toHaveLength(1);
    expect(
      piEvents.get(turn.runId)?.some((event) => event.type === "RUN_FINISHED"),
    ).toBe(false);
    const upstream = modelStreams.findLast(
      (entry) => entry.prompt === "SLOW:200",
    );
    await eventually(async () => upstream?.cutOff === true, 2_000);
    expect(upstream?.sent).toBeLessThan(200);
    // Stopped well before the 200 × 40ms stream would have ended on its own.
    expect(Date.now() - stopAt).toBeLessThan(4_000);
    expect(turn.text().length).toBeLessThan("tick ".length * 200);
    turn.close();

    const releasedIn = await eventually(
      async () => (await activeLocks(threadId)).length === 0,
      2_000,
    );
    expect(releasedIn).toBeLessThan(2_000);

    const next = await Turn.start(threadId, "Are you still there?");
    expect((await next.terminal()).type).toBe("RUN_FINISHED");
    expect(next.text()).toBe("Hello again.");
    next.close();
    expect(await activeLocks(threadId)).toHaveLength(0);
  }, 60_000);

  test("a model stream torn down mid-response emits RUN_ERROR, releases the lock, and the thread recovers", async () => {
    const threadId = `explode-${TAG}`;
    const turn = await Turn.start(threadId, "EXPLODE");
    const terminal = await turn.terminal();
    // A failure (not a person's stop) reaches the browser as RUN_ERROR, relayed from the Pi agent.
    expect(terminal.type).toBe("RUN_ERROR");
    expect(terminal.message?.length ?? 0).toBeGreaterThan(0);
    expect(turn.text()).toBe("partial answer ");
    expect(piEvents.get(turn.runId)?.at(-1)).toMatchObject({
      type: "RUN_ERROR",
      code: "PI_TURN_ERROR",
    });
    expect(
      turn
        .ownFrames()
        .some((frame) => payloadOf(frame)?.type === "RUN_FINISHED"),
    ).toBe(false);
    turn.close();

    await eventually(
      async () => (await activeLocks(threadId)).length === 0,
      2_000,
    );

    const next = await Turn.start(threadId, "Try again.");
    expect((await next.terminal()).type).toBe("RUN_FINISHED");
    expect(next.text()).toBe("Hello again.");
    next.close();
  }, 60_000);

  test("the runtime's createIntelligenceThreadLock is released after a PiAgUiAgent abort and can be taken again", async () => {
    const threadId = `lock-${TAG}`;
    const runId = `run-${crypto.randomUUID()}`;
    const lockInput = { threadId, runId, userId: USER_ID, agentId: AGENT_ID };

    const held = await runtime.threadLock.acquire(lockInput);
    expect(held).toEqual({ runId });
    expect((await activeLocks(threadId)).map((row) => row.run_id)).toEqual([
      runId,
    ]);
    // Held means held: a second run on the same thread is refused, not queued.
    expect(
      await runtime.threadLock.acquire({
        ...lockInput,
        runId: `run-${crypto.randomUUID()}`,
      }),
    ).toBeNull();

    const agent = await runtime.agentFor({
      actor: { id: USER_ID, role: "user" },
      botId: AGENT_ID,
    });
    expect(agent).toBeInstanceOf(PiAgUiAgent);
    const pi = agent as PiAgUiAgent;

    const events: Array<{ type: string; code?: string }> = [];
    let sawText!: () => void;
    const textSeen = new Promise<void>((resolve) => {
      sawText = resolve;
    });
    const finished = new Promise<void>((resolve, reject) => {
      pi.run({
        threadId,
        runId,
        state: {},
        messages: [{ id: "ask-lock", role: "user", content: "SLOW:200" }],
        tools: [],
        context: [],
        forwardedProps: {},
      }).subscribe({
        next: (event) => {
          events.push(event as { type: string; code?: string });
          if (event.type === "TEXT_MESSAGE_CONTENT") sawText();
        },
        error: reject,
        complete: resolve,
      });
    });
    try {
      await textSeen;
      pi.abortRun();
      await finished;
    } finally {
      await runtime.threadLock.release(lockInput);
    }

    expect(events.at(-1)).toMatchObject({ type: "RUN_ERROR", code: "ABORTED" });
    expect(events.some((event) => event.type === "RUN_FINISHED")).toBe(false);
    expect(await activeLocks(threadId)).toHaveLength(0);
    expect(busyReports).toContainEqual({ threadId, busy: false });

    const again = await runtime.threadLock.acquire({
      ...lockInput,
      runId: `run-${crypto.randomUUID()}`,
    });
    expect(again).not.toBeNull();
    await runtime.threadLock.release({ ...lockInput, runId: again!.runId });
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------
// 4. Concurrent turns
// ---------------------------------------------------------------------------------------------

describe("concurrent turns on separate threads", () => {
  test("stopping thread A mid-stream leaves thread B streaming to RUN_FINISHED with its full answer", async () => {
    const threadA = `concurrent-a-${TAG}`;
    const threadB = `concurrent-b-${TAG}`;
    const [a, b] = await Promise.all([
      Turn.start(threadA, "SLOW:200"),
      Turn.start(threadB, "SLOW:40"),
    ]);
    await Promise.all([a.untilText(), b.untilText()]);
    expect(await activeLocks(threadA)).toHaveLength(1);
    expect(await activeLocks(threadB)).toHaveLength(1);

    await a.stop();
    expect((await a.terminal()).type).toBe("RUN_FINISHED");
    expect(
      piEvents.get(a.runId)?.some((event) => event.type === "RUN_FINISHED"),
    ).toBe(false);
    const upstreamA = modelStreams.findLast(
      (entry) => entry.prompt === "SLOW:200",
    );
    await eventually(async () => upstreamA?.cutOff === true, 2_000);
    await eventually(
      async () => (await activeLocks(threadA)).length === 0,
      2_000,
    );

    // B is still running after A has ended, and keeps its lock.
    expect(await activeLocks(threadB)).toHaveLength(1);
    const terminalB = await b.terminal();
    expect(terminalB.type).toBe("RUN_FINISHED");
    expect(b.text()).toBe("tick ".repeat(40));
    expect(
      b.ownFrames().some((frame) => payloadOf(frame)?.type === "RUN_ERROR"),
    ).toBe(false);
    expect(
      modelStreams.findLast((entry) => entry.prompt === "SLOW:40"),
    ).toMatchObject({
      sent: 41,
      cutOff: false,
    });
    expect(piEvents.get(b.runId)?.at(-1)).toMatchObject({
      type: "RUN_FINISHED",
    });
    a.close();
    b.close();
    await eventually(
      async () => (await activeLocks(threadB)).length === 0,
      2_000,
    );

    // A recovers too.
    const retry = await Turn.start(threadA, "Back again.");
    expect((await retry.terminal()).type).toBe("RUN_FINISHED");
    retry.close();

    // Let the runtime finish deleting every lock row before the engine is shut down in afterAll.
    await eventually(async () => {
      const [row] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM ${sql(SCHEMA)}.locks WHERE thread_id LIKE ${`%${TAG}%`}
      `;
      return row?.count === 0;
    }, 5_000);
  }, 60_000);
});
