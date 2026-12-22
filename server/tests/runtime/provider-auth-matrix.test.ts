import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/client";
import type { OAuthCredentials } from "@mariozechner/pi-ai";
import { lastValueFrom, toArray } from "rxjs";
import { buildAgents } from "../../src/agent-builder";
import {
  PiAgUiAgent,
  type PiAgUiAgentOptions,
  PiProviderAuthError,
  type PiProviderId,
  type ResolveOAuthApiKeyFn,
  resolvePiProviderAuth,
} from "../../src/runtime";

/**
 * Ticket #7 — provider & OAuth auth matrix, proven on the wire.
 *
 * Every run below goes through the real `PiAgUiAgent` → `pi-agent-core` → `pi-ai` provider client
 * (Anthropic SDK, Google GenAI SDK, OpenAI SDK, ChatGPT Codex fetch) with NO custom `streamFn`.
 * The providers are pointed at a loopback HTTP server that records each request's method, path,
 * query and headers, and answers with a minimal but valid SSE stream for that provider's API. So
 * the assertions are about the bytes a provider would actually receive — which header carries the
 * credential, which URL is dialled — not about the resolver's return object.
 *
 * Every credential here is a fake `test-…` string. The real deploy `.env` is never read, and the
 * process's own provider variables are removed for the duration so pi-ai's `process.env` fallback
 * (`getEnvApiKey`) cannot mask a missing credential or leak a real one into a recorded header.
 */

type Recorded = {
  method: string;
  path: string;
  search: string;
  headers: Record<string, string>;
  body: string;
};

const PROVIDER_ENV_NAMES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_OAUTH_TOKEN",
  "GEMINI_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_CODEX_OAUTH_TOKEN",
  "CHATGPT_OAUTH_TOKEN",
  "OPENAI_OAUTH_TOKEN",
  "OPENROUTER_API_KEY",
  "OLLAMA_BASE_URL",
  "OLLAMA_HOST",
  "OLLAMA_API_KEY",
  "SUPABOTS_PROVIDER",
  "BOT_PROVIDER",
  "SUPABOTS_MODEL",
  "BOT_MODEL",
  "SUPABOTS_OPENAI_API",
  "COPILOTKIT_OPENAI_API",
  "SUPABOTS_RUNTIME",
  "PICKED_HARNESS_URL",
] as const;

const savedEnv = new Map<string, string | undefined>();
const requests: Recorded[] = [];
let server: ReturnType<typeof Bun.serve>;
let base: string;

function sse(events: Array<{ event?: string; data: unknown }>): Response {
  const body = events
    .map(
      ({ event, data }) =>
        `${event ? `event: ${event}\n` : ""}data: ${
          typeof data === "string" ? data : JSON.stringify(data)
        }\n\n`,
    )
    .join("");
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    },
  });
}

function anthropicStream(text: string): Response {
  return sse([
    {
      event: "message_start",
      data: {
        type: "message_start",
        message: {
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "claude-test",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    },
    {
      event: "content_block_start",
      data: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
    },
    {
      event: "content_block_delta",
      data: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
    },
    {
      event: "content_block_stop",
      data: { type: "content_block_stop", index: 0 },
    },
    {
      event: "message_delta",
      data: {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 2 },
      },
    },
    { event: "message_stop", data: { type: "message_stop" } },
  ]);
}

function geminiStream(text: string): Response {
  return sse([
    {
      data: {
        candidates: [
          {
            content: { role: "model", parts: [{ text }] },
            finishReason: "STOP",
            index: 0,
          },
        ],
        usageMetadata: {
          promptTokenCount: 1,
          candidatesTokenCount: 1,
          totalTokenCount: 2,
        },
      },
    },
  ]);
}

function chatCompletionsStream(text: string): Response {
  return sse([
    {
      data: {
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        created: 1,
        model: "test",
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: text },
            finish_reason: null,
          },
        ],
      },
    },
    {
      data: {
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        created: 1,
        model: "test",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      },
    },
    { data: "[DONE]" },
  ]);
}

function responsesStream(text: string): Response {
  const item = {
    type: "message",
    id: "msg_test",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  return sse([
    {
      event: "response.created",
      data: {
        type: "response.created",
        response: { id: "resp_test", status: "in_progress", output: [] },
      },
    },
    {
      event: "response.output_item.added",
      data: {
        type: "response.output_item.added",
        output_index: 0,
        item: { ...item, status: "in_progress", content: [] },
      },
    },
    {
      event: "response.content_part.added",
      data: {
        type: "response.content_part.added",
        item_id: "msg_test",
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      },
    },
    {
      event: "response.output_text.delta",
      data: {
        type: "response.output_text.delta",
        item_id: "msg_test",
        output_index: 0,
        content_index: 0,
        delta: text,
      },
    },
    {
      event: "response.output_item.done",
      data: { type: "response.output_item.done", output_index: 0, item },
    },
    {
      event: "response.completed",
      data: {
        type: "response.completed",
        response: {
          id: "resp_test",
          status: "completed",
          output: [item],
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            total_tokens: 2,
            input_tokens_details: { cached_tokens: 0 },
          },
        },
      },
    },
  ]);
}

beforeAll(() => {
  for (const name of PROVIDER_ENV_NAMES) {
    savedEnv.set(name, process.env[name]);
    delete process.env[name];
  }
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const headers: Record<string, string> = {};
      request.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      requests.push({
        method: request.method,
        path: url.pathname,
        search: url.search,
        headers,
        body: request.method === "POST" ? await request.text() : "",
      });
      // ChatGPT Codex tries a WebSocket first; refusing the upgrade makes it fall back to SSE.
      if (headers.upgrade?.toLowerCase() === "websocket") {
        return new Response("no websockets here", { status: 404 });
      }
      const path = url.pathname;
      if (path.endsWith("/v1/messages"))
        return anthropicStream("pong-anthropic");
      if (path.includes(":streamGenerateContent"))
        return geminiStream("pong-gemini");
      if (path.endsWith("/chat/completions"))
        return chatCompletionsStream("pong-completions");
      if (path.endsWith("/responses")) return responsesStream("pong-responses");
      return new Response(`unexpected path ${path}`, { status: 404 });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server?.stop(true);
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  requests.length = 0;
});

function input(
  threadId = "matrix-thread",
  runId = "matrix-run",
): RunAgentInput {
  return {
    threadId,
    runId,
    state: {},
    messages: [{ id: "user-1", role: "user", content: "ping" }],
    tools: [],
    context: [],
    forwardedProps: {},
  };
}

async function run(options: PiAgUiAgentOptions, runInput = input()) {
  const agent = new PiAgUiAgent({ agentId: "matrix", ...options });
  return lastValueFrom(agent.run(runInput).pipe(toArray()));
}

function typesOf(events: BaseEvent[]): string[] {
  return events.map((event) => event.type);
}

function textOf(events: BaseEvent[]): string {
  return events
    .filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT)
    .map((event) => (event as BaseEvent & { delta: string }).delta)
    .join("");
}

function runError(events: BaseEvent[]) {
  return events.find((event) => event.type === EventType.RUN_ERROR) as
    | (BaseEvent & { message: string; code: string })
    | undefined;
}

/** The model-call requests only (Codex's refused WebSocket upgrade is recorded separately). */
function modelCalls(): Recorded[] {
  return requests.filter((request) => request.method === "POST");
}

function onlyModelCall(): Recorded {
  const calls = modelCalls();
  expect(calls).toHaveLength(1);
  return calls[0]!;
}

function expectFinished(events: BaseEvent[], text: string) {
  expect(runError(events)).toBeUndefined();
  expect(typesOf(events)[0]).toBe(EventType.RUN_STARTED);
  expect(typesOf(events).at(-1)).toBe(EventType.RUN_FINISHED);
  expect(textOf(events)).toBe(text);
}

/** Fails if any recorded request carries `secret` in any header value. */
function expectNoHeaderContains(secret: string) {
  for (const request of requests) {
    for (const [name, value] of Object.entries(request.headers)) {
      if (value.includes(secret)) {
        throw new Error(
          `credential leaked in header "${name}" of ${request.method} ${request.path}`,
        );
      }
    }
  }
}

function fakeCodexJwt(accountId: string): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return [
    encode({ alg: "none", typ: "JWT" }),
    encode({
      "https://api.openai.com/auth": { chatgpt_account_id: accountId },
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
    "test-signature",
  ].join(".");
}

// ---------------------------------------------------------------------------------------------
// Anthropic / Claude
// ---------------------------------------------------------------------------------------------

describe("Anthropic / Claude on the wire", () => {
  test("ANTHROPIC_API_KEY is sent as x-api-key, never as a Bearer token", async () => {
    const events = await run({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      env: {
        ANTHROPIC_API_KEY: "test-anthropic-api-key",
        ANTHROPIC_BASE_URL: base,
      },
    });
    expectFinished(events, "pong-anthropic");

    const call = onlyModelCall();
    expect(call.path).toBe("/v1/messages");
    expect(call.headers["x-api-key"]).toBe("test-anthropic-api-key");
    expect(call.headers.authorization).toBeUndefined();
    expect(call.headers["anthropic-beta"] ?? "").not.toContain("oauth");
    expect(JSON.parse(call.body).model).toBe("claude-sonnet-4-5");
  });

  test("CLAUDE_CODE_OAUTH_TOKEN is sent as Authorization: Bearer with the OAuth beta, and wins over ANTHROPIC_API_KEY", async () => {
    const events = await run({
      provider: "claude",
      model: "claude-sonnet-4-5",
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-test-claude-code-token",
        ANTHROPIC_API_KEY: "test-anthropic-api-key-should-not-be-sent",
        ANTHROPIC_BASE_URL: base,
      },
    });
    expectFinished(events, "pong-anthropic");

    const call = onlyModelCall();
    expect(call.path).toBe("/v1/messages");
    expect(call.headers.authorization).toBe(
      "Bearer sk-ant-oat01-test-claude-code-token",
    );
    expect(call.headers["x-api-key"]).toBeUndefined();
    expect(call.headers["anthropic-beta"]).toContain("oauth-2025-04-20");
    expect(call.headers["anthropic-beta"]).toContain("claude-code-20250219");
    expectNoHeaderContains("test-anthropic-api-key-should-not-be-sent");
  });

  test("stored Anthropic OAuth credentials are refreshed and the refreshed access token is what goes on the wire", async () => {
    const stored: OAuthCredentials = {
      refresh: "test-refresh-token",
      access: "sk-ant-oat01-test-expired-access",
      expires: Date.now() - 60_000,
    };
    const refreshed: OAuthCredentials = {
      refresh: "test-refresh-token-2",
      access: "sk-ant-oat01-test-refreshed-access",
      expires: Date.now() + 3_600_000,
    };
    const refreshCalls: string[] = [];
    const resolveOAuthApiKey = (async (providerId, credentials) => {
      refreshCalls.push(providerId);
      expect(credentials[providerId]?.refresh).toBe("test-refresh-token");
      return { apiKey: refreshed.access, newCredentials: refreshed };
    }) as ResolveOAuthApiKeyFn;

    const resolvedConfigs: Awaited<ReturnType<typeof resolvePiProviderAuth>>[] =
      [];
    const events = await run({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      oauthCredentials: { anthropic: stored },
      env: {
        ANTHROPIC_API_KEY: "test-anthropic-api-key-should-not-be-sent",
        ANTHROPIC_BASE_URL: base,
      },
      resolveAuth: async (authInput) => {
        const resolved = await resolvePiProviderAuth({
          ...authInput,
          resolveOAuthApiKey,
        });
        resolvedConfigs.push(resolved);
        return resolved;
      },
    });
    expectFinished(events, "pong-anthropic");
    expect(refreshCalls).toEqual(["anthropic"]);
    expect(resolvedConfigs[0]?.authSource).toBe("oauth:anthropic");
    expect(resolvedConfigs[0]?.updatedOAuthCredentials).toEqual(refreshed);

    const call = onlyModelCall();
    expect(call.headers.authorization).toBe(
      "Bearer sk-ant-oat01-test-refreshed-access",
    );
    expect(call.headers["x-api-key"]).toBeUndefined();
    expectNoHeaderContains("sk-ant-oat01-test-expired-access");
    expectNoHeaderContains("test-anthropic-api-key-should-not-be-sent");
  });

  test("unexpired stored Anthropic OAuth credentials go on the wire through pi-ai's real OAuth resolver", async () => {
    const events = await run({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      oauthCredentials: {
        anthropic: {
          refresh: "test-refresh-token",
          access: "sk-ant-oat01-test-live-access",
          expires: Date.now() + 3_600_000,
        },
      },
      env: { ANTHROPIC_BASE_URL: base },
    });
    expectFinished(events, "pong-anthropic");
    expect(onlyModelCall().headers.authorization).toBe(
      "Bearer sk-ant-oat01-test-live-access",
    );
  });

  for (const suffix of ["", "/", "/v1", "/v1/", "/proxy/anthropic/v1"]) {
    test(`custom ANTHROPIC_BASE_URL "${suffix || "(bare)"}" never dials /v1/v1/messages`, async () => {
      const events = await run({
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        env: {
          ANTHROPIC_API_KEY: "test-anthropic-api-key",
          ANTHROPIC_BASE_URL: `${base}${suffix}`,
        },
      });
      expectFinished(events, "pong-anthropic");
      const call = onlyModelCall();
      expect(call.path).not.toContain("/v1/v1/");
      expect(call.path).toBe(
        suffix.startsWith("/proxy")
          ? "/proxy/anthropic/v1/messages"
          : "/v1/messages",
      );
    });
  }

  test("custom ANTHROPIC_BASE_URL also applies to a non-catalog Claude model", async () => {
    const events = await run({
      provider: "anthropic",
      model: "claude-test-not-in-catalog",
      env: {
        ANTHROPIC_API_KEY: "test-anthropic-api-key",
        ANTHROPIC_BASE_URL: `${base}/v1`,
      },
    });
    expectFinished(events, "pong-anthropic");
    const call = onlyModelCall();
    expect(call.path).toBe("/v1/messages");
    expect(JSON.parse(call.body).model).toBe("claude-test-not-in-catalog");
  });
});

// ---------------------------------------------------------------------------------------------
// Google Gemini
// ---------------------------------------------------------------------------------------------

/**
 * KNOWN DEFECT (found by this suite, #7): Google OAuth bearer runs do not work on the wire.
 *
 * `resolvePiProviderAuth` puts the OAuth access token in `model.headers.Authorization` and returns
 * `apiKey: undefined`. pi-ai's `streamSimpleGoogle` then throws `No API key for provider: google`
 * before dialling, unless `GEMINI_API_KEY` is in `process.env` — in which case `@google/genai`'s
 * `NodeAuth.addKeyHeader` appends that key as `x-goog-api-key` next to the Bearer token, so Google
 * authenticates the request with the API key, not the OAuth token. pi-ai's Google client offers no
 * way to send a Bearer token without an API key, so the fix belongs in `server/src/runtime/`
 * (a Google OAuth stream path that does not go through `GoogleGenAI({ apiKey })`).
 *
 * These tests state the CORRECT wire behaviour and run as `test.failing`: Bun reports them as
 * passing while the defect stands and fails them the moment it is fixed — at which point switch
 * this helper back to `test`.
 */
const googleOAuthKnownDefect = test.failing;

describe("Google Gemini on the wire", () => {
  for (const keyName of ["GOOGLE_API_KEY", "GEMINI_API_KEY"] as const) {
    test(`${keyName} is sent as x-goog-api-key with no Authorization header`, async () => {
      const events = await run({
        provider: "gemini",
        model: "gemini-2.5-flash",
        baseUrl: `${base}/v1beta`,
        env: { [keyName]: `test-${keyName.toLowerCase()}` },
      });
      expectFinished(events, "pong-gemini");

      const call = onlyModelCall();
      expect(call.path).toBe(
        "/v1beta/models/gemini-2.5-flash:streamGenerateContent",
      );
      expect(call.search).toContain("alt=sse");
      expect(call.headers["x-goog-api-key"]).toBe(
        `test-${keyName.toLowerCase()}`,
      );
      expect(call.headers.authorization).toBeUndefined();
      expect(call.search).not.toContain("key=");
    });
  }

  googleOAuthKnownDefect(
    "GOOGLE_OAUTH_TOKEN is sent as Authorization: Bearer and NOT as x-goog-api-key",
    async () => {
      const events = await run({
        provider: "google",
        model: "gemini-2.5-flash",
        baseUrl: `${base}/v1beta`,
        env: { GOOGLE_OAUTH_TOKEN: "test-google-oauth-access-token" },
      });
      expectFinished(events, "pong-gemini");

      const call = onlyModelCall();
      expect(call.headers.authorization).toBe(
        "Bearer test-google-oauth-access-token",
      );
      expect(call.headers["x-goog-api-key"]).toBeUndefined();
      expect(call.search).not.toContain("key=");
    },
  );

  googleOAuthKnownDefect(
    "GOOGLE_OAUTH_TOKEN wins over GEMINI_API_KEY and the API key never reaches the wire",
    async () => {
      const events = await run({
        provider: "google",
        model: "gemini-2.5-flash",
        baseUrl: `${base}/v1beta`,
        env: {
          GOOGLE_OAUTH_TOKEN: "test-google-oauth-access-token",
          GEMINI_API_KEY: "test-gemini-key-should-not-be-sent",
        },
      });
      expectFinished(events, "pong-gemini");
      const call = onlyModelCall();
      expect(call.headers.authorization).toBe(
        "Bearer test-google-oauth-access-token",
      );
      expect(call.headers["x-goog-api-key"]).toBeUndefined();
      expectNoHeaderContains("test-gemini-key-should-not-be-sent");
    },
  );

  googleOAuthKnownDefect(
    "a process-level GEMINI_API_KEY does not ride along with an OAuth bearer run",
    async () => {
      process.env.GEMINI_API_KEY = "test-process-gemini-key-should-not-be-sent";
      try {
        const events = await run({
          provider: "google",
          model: "gemini-2.5-flash",
          baseUrl: `${base}/v1beta`,
          env: { GOOGLE_OAUTH_TOKEN: "test-google-oauth-access-token" },
        });
        expectFinished(events, "pong-gemini");
        const call = onlyModelCall();
        expect(call.headers.authorization).toBe(
          "Bearer test-google-oauth-access-token",
        );
        expect(call.headers["x-goog-api-key"]).toBeUndefined();
        expectNoHeaderContains("test-process-gemini-key-should-not-be-sent");
      } finally {
        delete process.env.GEMINI_API_KEY;
      }
    },
  );

  googleOAuthKnownDefect(
    "stored Google OAuth credentials with a custom resolver go on the wire as a Bearer token",
    async () => {
      const resolveOAuthApiKey = (async () => ({
        apiKey: "test-google-stored-oauth-access",
        newCredentials: {
          refresh: "test-google-refresh",
          access: "test-google-stored-oauth-access",
          expires: Date.now() + 3_600_000,
        },
      })) as ResolveOAuthApiKeyFn;
      const events = await run({
        provider: "google",
        model: "gemini-2.5-flash",
        baseUrl: `${base}/v1beta`,
        oauthCredentials: {
          google: {
            refresh: "test-google-refresh",
            access: "test-google-old-access",
            expires: 0,
          },
        },
        env: {},
        resolveAuth: (authInput) =>
          resolvePiProviderAuth({ ...authInput, resolveOAuthApiKey }),
      });
      expectFinished(events, "pong-gemini");
      const call = onlyModelCall();
      expect(call.headers.authorization).toBe(
        "Bearer test-google-stored-oauth-access",
      );
      expect(call.headers["x-goog-api-key"]).toBeUndefined();
    },
  );

  test("an unregistered Google OAuth credential throws PiProviderAuthError and dials nothing", async () => {
    const credentials: OAuthCredentials = {
      refresh: "test-google-refresh",
      access: "test-google-access",
      expires: Date.now() + 3_600_000,
    };
    await expect(
      resolvePiProviderAuth({
        provider: "google",
        oauthCredentials: { google: credentials },
        env: {},
      }),
    ).rejects.toBeInstanceOf(PiProviderAuthError);
    await expect(
      resolvePiProviderAuth({
        provider: "gemini",
        oauthCredentials: { "google-gemini": credentials },
        env: {},
      }),
    ).rejects.toThrow(/not registered in pi-ai/);

    const events = await run({
      provider: "google",
      baseUrl: `${base}/v1beta`,
      oauthCredentials: { google: credentials },
      env: {},
    });
    expect(typesOf(events)).toEqual([
      EventType.RUN_STARTED,
      EventType.RUN_ERROR,
    ]);
    expect(runError(events)?.code).toBe("PI_PROVIDER_AUTH_MISSING");
    expect(runError(events)?.message).toContain("not registered");
    expect(requests).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// OpenAI / ChatGPT
// ---------------------------------------------------------------------------------------------

describe("OpenAI / ChatGPT on the wire", () => {
  test("OPENAI_API_KEY with a custom OPENAI_BASE_URL is sent as Authorization: Bearer on /v1/chat/completions", async () => {
    const events = await run({
      provider: "openai",
      model: "gpt-4.1",
      env: { OPENAI_API_KEY: "test-openai-api-key", OPENAI_BASE_URL: base },
    });
    expectFinished(events, "pong-completions");
    const call = onlyModelCall();
    expect(call.path).toBe("/v1/chat/completions");
    expect(call.headers.authorization).toBe("Bearer test-openai-api-key");
    expect(JSON.parse(call.body).model).toBe("gpt-4.1");
  });

  test("custom OPENAI_BASE_URL with a trailing /v1/ is not doubled", async () => {
    const events = await run({
      provider: "openai",
      model: "my-compatible-model",
      env: {
        OPENAI_API_KEY: "test-openai-api-key",
        OPENAI_BASE_URL: `${base}/v1/`,
      },
    });
    expectFinished(events, "pong-completions");
    const call = onlyModelCall();
    expect(call.path).toBe("/v1/chat/completions");
    expect(JSON.parse(call.body).model).toBe("my-compatible-model");
  });

  test("SUPABOTS_OPENAI_API=responses routes a custom OPENAI_BASE_URL through the Responses API", async () => {
    const events = await run({
      provider: "openai",
      model: "gpt-4.1",
      env: {
        OPENAI_API_KEY: "test-openai-api-key",
        OPENAI_BASE_URL: base,
        SUPABOTS_OPENAI_API: "responses",
      },
    });
    expectFinished(events, "pong-responses");
    const call = onlyModelCall();
    expect(call.path).toBe("/v1/responses");
    expect(call.headers.authorization).toBe("Bearer test-openai-api-key");
  });

  test("a keyless custom OPENAI_BASE_URL (vLLM / LM Studio) sends the local placeholder, never another provider's key", async () => {
    const events = await run({
      provider: "openai",
      model: "local-model",
      env: {
        OPENAI_BASE_URL: base,
        ANTHROPIC_API_KEY: "test-anthropic-key-should-not-be-sent",
      },
    });
    expectFinished(events, "pong-completions");
    expect(onlyModelCall().headers.authorization).toBe("Bearer local");
    expectNoHeaderContains("test-anthropic-key-should-not-be-sent");
  });

  for (const tokenName of [
    "OPENAI_CODEX_OAUTH_TOKEN",
    "CHATGPT_OAUTH_TOKEN",
  ] as const) {
    test(`${tokenName} reaches the ChatGPT Codex backend as Bearer + chatgpt-account-id`, async () => {
      const token = fakeCodexJwt(`acct-${tokenName.toLowerCase()}`);
      const events = await run({
        provider: "openai-codex",
        model: "gpt-5.2-codex",
        baseUrl: `${base}/backend-api`,
        env: { [tokenName]: token },
      });
      expectFinished(events, "pong-responses");
      const call = onlyModelCall();
      expect(call.path).toBe("/backend-api/codex/responses");
      expect(call.headers.authorization).toBe(`Bearer ${token}`);
      expect(call.headers["chatgpt-account-id"]).toBe(
        `acct-${tokenName.toLowerCase()}`,
      );
    });
  }

  test("provider=openai with no API key falls back to the ChatGPT subscription token (Codex backend)", async () => {
    const token = fakeCodexJwt("acct-fallback");
    const resolved = await resolvePiProviderAuth({
      provider: "chatgpt",
      env: { CHATGPT_OAUTH_TOKEN: token },
    });
    expect(resolved.provider).toBe("openai-codex");
    expect(resolved.authMethod).toBe("oauth");
    expect(resolved.authSource).toBe("CHATGPT_OAUTH_TOKEN");
    expect(resolved.model.api).toBe("openai-codex-responses");

    const events = await run({
      provider: "chatgpt",
      env: { CHATGPT_OAUTH_TOKEN: token },
      resolveAuth: async (authInput) => {
        const result = await resolvePiProviderAuth(authInput);
        return {
          ...result,
          model: { ...result.model, baseUrl: `${base}/backend-api` },
        };
      },
    });
    expectFinished(events, "pong-responses");
    const call = onlyModelCall();
    expect(call.path).toBe("/backend-api/codex/responses");
    expect(call.headers.authorization).toBe(`Bearer ${token}`);
    expect(call.headers["chatgpt-account-id"]).toBe("acct-fallback");
  });

  test("OPENAI_API_KEY wins over a ChatGPT token when both are set", async () => {
    const token = fakeCodexJwt("acct-should-not-be-used");
    const events = await run({
      provider: "openai",
      model: "gpt-4.1",
      env: {
        OPENAI_API_KEY: "test-openai-api-key",
        OPENAI_BASE_URL: base,
        CHATGPT_OAUTH_TOKEN: token,
      },
    });
    expectFinished(events, "pong-completions");
    expect(onlyModelCall().headers.authorization).toBe(
      "Bearer test-openai-api-key",
    );
    expectNoHeaderContains(token);
  });
});

// ---------------------------------------------------------------------------------------------
// OpenRouter & Ollama
// ---------------------------------------------------------------------------------------------

describe("OpenRouter and Ollama on the wire", () => {
  test("OPENROUTER_API_KEY is sent as Bearer and the vendor-prefixed model ID is kept intact", async () => {
    const events = await run({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4.5",
      baseUrl: `${base}/api/v1`,
      env: {
        OPENROUTER_API_KEY: "test-openrouter-key",
        ANTHROPIC_API_KEY: "test-anthropic-key-should-not-be-sent",
      },
    });
    expectFinished(events, "pong-completions");
    const call = onlyModelCall();
    expect(call.path).toBe("/api/v1/chat/completions");
    expect(call.headers.authorization).toBe("Bearer test-openrouter-key");
    expect(JSON.parse(call.body).model).toBe("anthropic/claude-sonnet-4.5");
    expectNoHeaderContains("test-anthropic-key-should-not-be-sent");
  });

  test("OpenRouter keeps every vendor prefix (google/…, openai/…, meta-llama/…)", async () => {
    for (const modelId of [
      "google/gemini-2.5-pro",
      "openai/gpt-4.1",
      "meta-llama/llama-3.3-70b-instruct",
    ]) {
      requests.length = 0;
      const events = await run({
        provider: "openrouter",
        model: modelId,
        baseUrl: `${base}/api/v1`,
        env: { OPENROUTER_API_KEY: "test-openrouter-key" },
      });
      expectFinished(events, "pong-completions");
      expect(JSON.parse(onlyModelCall().body).model).toBe(modelId);
    }
  });

  test("Ollama runs keyless against a bare OLLAMA_BASE_URL normalized to /v1", async () => {
    const events = await run({
      provider: "ollama",
      model: "llama3.2",
      env: { OLLAMA_BASE_URL: base },
    });
    expectFinished(events, "pong-completions");
    const call = onlyModelCall();
    expect(call.path).toBe("/v1/chat/completions");
    expect(call.headers.authorization).toBe("Bearer ollama");
    expect(JSON.parse(call.body).model).toBe("llama3.2");
  });

  test("Ollama base URLs with a trailing slash or an existing /v1 are not doubled", async () => {
    for (const raw of [`${base}/`, `${base}/v1`, `${base}/v1/`]) {
      requests.length = 0;
      const events = await run({
        provider: "ollama",
        model: "ollama/qwen2.5",
        env: { OLLAMA_HOST: raw },
      });
      expectFinished(events, "pong-completions");
      const call = onlyModelCall();
      expect(call.path).toBe("/v1/chat/completions");
      expect(JSON.parse(call.body).model).toBe("qwen2.5");
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Missing credentials
// ---------------------------------------------------------------------------------------------

describe("missing credentials", () => {
  const cases: Array<{ provider: string; id: PiProviderId; hint: RegExp }> = [
    { provider: "anthropic", id: "anthropic", hint: /ANTHROPIC_API_KEY/ },
    { provider: "claude", id: "anthropic", hint: /CLAUDE_CODE_OAUTH_TOKEN/ },
    { provider: "gemini", id: "google", hint: /GOOGLE_API_KEY/ },
    { provider: "openai", id: "openai", hint: /OPENAI_API_KEY/ },
    { provider: "codex", id: "openai-codex", hint: /OPENAI_CODEX_OAUTH_TOKEN/ },
    { provider: "openrouter", id: "openrouter", hint: /OPENROUTER_API_KEY/ },
  ];

  for (const { provider, id, hint } of cases) {
    test(`${provider}: PiProviderAuthError from the resolver, RUN_ERROR from the agent, zero requests`, async () => {
      let thrown: unknown;
      try {
        await resolvePiProviderAuth({ provider, env: {} });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(PiProviderAuthError);
      expect((thrown as PiProviderAuthError).provider).toBe(id);
      expect((thrown as PiProviderAuthError).code).toBe(
        "PI_PROVIDER_AUTH_MISSING",
      );
      expect((thrown as Error).message).toMatch(hint);

      const events = await run({ provider, env: {} });
      expect(typesOf(events)).toEqual([
        EventType.RUN_STARTED,
        EventType.RUN_ERROR,
      ]);
      expect(runError(events)?.code).toBe("PI_PROVIDER_AUTH_MISSING");
      expect(runError(events)?.message).toMatch(hint);
      expect(requests).toHaveLength(0);
    });
  }

  test("whitespace-only variables count as missing", async () => {
    await expect(
      resolvePiProviderAuth({
        provider: "anthropic",
        env: { ANTHROPIC_API_KEY: "   ", CLAUDE_CODE_OAUTH_TOKEN: "\n" },
      }),
    ).rejects.toBeInstanceOf(PiProviderAuthError);
  });

  test("a key for a different provider never satisfies the selected one", async () => {
    await expect(
      resolvePiProviderAuth({
        provider: "anthropic",
        env: {
          OPENAI_API_KEY: "test-openai",
          GOOGLE_API_KEY: "test-google",
          OPENROUTER_API_KEY: "test-openrouter",
        },
      }),
    ).rejects.toBeInstanceOf(PiProviderAuthError);
    await expect(
      resolvePiProviderAuth({
        provider: "openrouter",
        env: { OPENAI_API_KEY: "test-openai", ANTHROPIC_API_KEY: "test-ant" },
      }),
    ).rejects.toBeInstanceOf(PiProviderAuthError);
  });

  test("Ollama never needs a credential", async () => {
    const resolved = await resolvePiProviderAuth({
      provider: "ollama",
      env: {},
    });
    expect(resolved.authMethod).toBe("local");
    expect(resolved.apiKey).toBe("ollama");
    expect(resolved.baseUrl).toBe("http://127.0.0.1:11434/v1");
  });
});

// ---------------------------------------------------------------------------------------------
// Cross-provider isolation
// ---------------------------------------------------------------------------------------------

describe("cross-provider runModel isolation", () => {
  const ALL_KEYS = {
    ANTHROPIC_API_KEY: "test-iso-anthropic",
    GOOGLE_API_KEY: "test-iso-google",
    OPENAI_API_KEY: "test-iso-openai",
    OPENROUTER_API_KEY: "test-iso-openrouter",
  };

  test("with every provider's key present, each provider resolves exactly its own", async () => {
    const expectations: Array<[string, string]> = [
      ["anthropic", "test-iso-anthropic"],
      ["gemini", "test-iso-google"],
      ["openai", "test-iso-openai"],
      ["openrouter", "test-iso-openrouter"],
    ];
    for (const [provider, key] of expectations) {
      const resolved = await resolvePiProviderAuth({ provider, env: ALL_KEYS });
      expect(resolved.apiKey).toBe(key);
    }
  });

  test("switching provider mid-session on one thread sends each provider only its own key", async () => {
    const env = {
      ...ALL_KEYS,
      ANTHROPIC_BASE_URL: base,
      OPENAI_BASE_URL: base,
    };
    const session = new PiAgUiAgent({
      agentId: "iso",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      env,
    });

    const first = await lastValueFrom(
      session.run(input("iso-thread", "iso-run-1")).pipe(toArray()),
    );
    expectFinished(first, "pong-anthropic");
    const anthropicCall = onlyModelCall();
    expect(anthropicCall.headers["x-api-key"]).toBe("test-iso-anthropic");

    // Mid-session switch: same thread, same env, different provider (what a per-run model pick does).
    requests.length = 0;
    const switched = new PiAgUiAgent({
      agentId: "iso",
      provider: "openai",
      model: "gpt-4.1",
      env,
    });
    const second = await lastValueFrom(
      switched.run(input("iso-thread", "iso-run-2")).pipe(toArray()),
    );
    expectFinished(second, "pong-completions");
    const openaiCall = onlyModelCall();
    expect(openaiCall.headers.authorization).toBe("Bearer test-iso-openai");
    expectNoHeaderContains("test-iso-anthropic");

    // And back again, through OpenRouter, still with nothing borrowed.
    requests.length = 0;
    const third = await lastValueFrom(
      new PiAgUiAgent({
        agentId: "iso",
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4.5",
        baseUrl: `${base}/api/v1`,
        env,
      })
        .run(input("iso-thread", "iso-run-3"))
        .pipe(toArray()),
    );
    expectFinished(third, "pong-completions");
    expect(onlyModelCall().headers.authorization).toBe(
      "Bearer test-iso-openrouter",
    );
    expectNoHeaderContains("test-iso-anthropic");
    expectNoHeaderContains("test-iso-openai");
  });

  test("buildAgents hands the deployment key only to a run on the deployment's own provider", async () => {
    const agents = await buildAgents(
      [
        {
          id: "general-assistant",
          name: "General Assistant",
          type: "built_in",
          systemPrompt: "Be helpful.",
        },
      ],
      { provider: "anthropic", defaultModel: "claude-sonnet-4-5" },
      "test-deployment-anthropic-key",
    );
    const agent = agents["general-assistant"];
    expect(agent).toBeInstanceOf(PiAgUiAgent);
    const options = (agent as unknown as { options: PiAgUiAgentOptions })
      .options;
    expect(options.provider).toBe("anthropic");
    expect(options.apiKey).toBe("test-deployment-anthropic-key");

    // The deployment key travels with the Pi agent; a clone switched to OpenAI by a per-run
    // model choice must resolve its own credential rather than reuse the Anthropic one.
    const switched = new PiAgUiAgent({
      ...options,
      provider: "openai",
      model: "gpt-4.1",
      apiKey: undefined,
      env: { OPENAI_API_KEY: "test-iso-openai", OPENAI_BASE_URL: base },
    });
    const events = await lastValueFrom(
      switched.run(input("iso-thread-2", "iso-run-4")).pipe(toArray()),
    );
    expectFinished(events, "pong-completions");
    expect(onlyModelCall().headers.authorization).toBe(
      "Bearer test-iso-openai",
    );
    expectNoHeaderContains("test-deployment-anthropic-key");
  });
});
