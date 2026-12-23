import { describe, expect, test } from "bun:test";
import { EventType, type RunAgentInput } from "@ag-ui/client";
import type { Context, Model, OAuthCredentials } from "@mariozechner/pi-ai";
import { lastValueFrom, toArray } from "rxjs";
import {
  buildAgents,
  type RegisteredAgent,
  runtimeModelForEnvironment,
} from "../../src/agent-builder";
import {
  createGoogleOAuthStreamFn,
  defaultPiModelFor,
  normalizePiProvider,
  omitDisabledThinking,
  PiAgUiAgent,
  PiProviderAuthError,
  parseProviderAndModel,
  resolvePiModel,
  resolvePiProviderAuth,
  streamGoogleOAuth,
} from "../../src/runtime";

describe("Pi provider normalization & model parsing", () => {
  test("normalizes provider aliases", () => {
    expect(normalizePiProvider("claude")).toBe("anthropic");
    expect(normalizePiProvider("CLAUDE-CODE")).toBe("anthropic");
    expect(normalizePiProvider("gemini")).toBe("google");
    expect(normalizePiProvider("google-generative-ai")).toBe("google");
    expect(normalizePiProvider("chatgpt")).toBe("openai");
    expect(normalizePiProvider("openai-codex")).toBe("openai-codex");
    expect(normalizePiProvider("copilot")).toBe("github-copilot");
    expect(normalizePiProvider("github-copilot")).toBe("github-copilot");
    expect(normalizePiProvider("openrouter")).toBe("openrouter");
    expect(normalizePiProvider("opencode")).toBe("opencode");
    expect(normalizePiProvider("opencode-go")).toBe("opencode-go");
    expect(normalizePiProvider("ollama")).toBe("ollama");
    expect(normalizePiProvider("local")).toBe("ollama");
    expect(normalizePiProvider("unknown-vendor")).toBeUndefined();
  });

  test("parses provider/model specs and preserves OpenRouter vendor prefixes", () => {
    expect(parseProviderAndModel("anthropic/claude-sonnet-4-5")).toEqual({
      provider: "anthropic",
      modelId: "claude-sonnet-4-5",
    });
    expect(parseProviderAndModel("gemini/gemini-2.5-pro")).toEqual({
      provider: "google",
      modelId: "gemini-2.5-pro",
    });
    expect(parseProviderAndModel("ollama/llama3.2")).toEqual({
      provider: "ollama",
      modelId: "llama3.2",
    });
    expect(
      parseProviderAndModel("anthropic/claude-sonnet-4.5", "openrouter"),
    ).toEqual({
      provider: "openrouter",
      modelId: "anthropic/claude-sonnet-4.5",
    });
    // M2: Native OpenRouter router aliases (`openrouter/auto`, `openrouter/free`) must never be stripped.
    expect(parseProviderAndModel("openrouter/auto", "openrouter")).toEqual({
      provider: "openrouter",
      modelId: "openrouter/auto",
    });
    expect(
      parseProviderAndModel("openrouter/openrouter/auto", "openrouter"),
    ).toEqual({
      provider: "openrouter",
      modelId: "openrouter/auto",
    });
    expect(parseProviderAndModel("openrouter/free")).toEqual({
      provider: "openrouter",
      modelId: "openrouter/free",
    });
    expect(
      parseProviderAndModel(
        "openrouter/anthropic/claude-sonnet-4.5",
        "openrouter",
      ),
    ).toEqual({
      provider: "openrouter",
      modelId: "anthropic/claude-sonnet-4.5",
    });
  });
});

describe("Pi provider & OAuth credential resolution", () => {
  test("resolves Anthropic via ANTHROPIC_API_KEY", async () => {
    const resolved = await resolvePiProviderAuth({
      provider: "anthropic",
      model: "claude-3-7-sonnet-20250219",
      env: { ANTHROPIC_API_KEY: "sk-ant-api03-test" },
    });

    expect(resolved.provider).toBe("anthropic");
    expect(resolved.apiKey).toBe("sk-ant-api03-test");
    expect(resolved.authMethod).toBe("api_key");
    expect(resolved.authSource).toBe("ANTHROPIC_API_KEY");
    expect(resolved.model.provider).toBe("anthropic");
    expect(resolved.model.api).toBe("anthropic-messages");
  });

  test("prefers CLAUDE_CODE_OAUTH_TOKEN over ANTHROPIC_API_KEY for Claude OAuth", async () => {
    const resolved = await resolvePiProviderAuth({
      provider: "claude",
      env: {
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-oauth-token",
        ANTHROPIC_API_KEY: "sk-ant-api03-fallback",
      },
    });

    expect(resolved.provider).toBe("anthropic");
    expect(resolved.apiKey).toBe("sk-ant-oat01-oauth-token");
    expect(resolved.authMethod).toBe("oauth");
    expect(resolved.authSource).toBe("CLAUDE_CODE_OAUTH_TOKEN");
  });

  test("resolves and refreshes stored Anthropic OAuth credentials", async () => {
    const stored: OAuthCredentials = {
      refresh: "refresh-token-1",
      access: "expired-access",
      expires: Date.now() - 10_000,
    };
    const refreshed: OAuthCredentials = {
      refresh: "refresh-token-2",
      access: "fresh-oauth-access",
      expires: Date.now() + 3600_000,
    };

    const resolved = await resolvePiProviderAuth({
      provider: "anthropic",
      oauthCredentials: { anthropic: stored },
      env: {},
      resolveOAuthApiKey: async (providerId) => {
        expect(providerId).toBe("anthropic");
        return { apiKey: "fresh-oauth-access", newCredentials: refreshed };
      },
    });

    expect(resolved.provider).toBe("anthropic");
    expect(resolved.apiKey).toBe("fresh-oauth-access");
    expect(resolved.authMethod).toBe("oauth");
    expect(resolved.authSource).toBe("oauth:anthropic");
    expect(resolved.updatedOAuthCredentials).toEqual(refreshed);
  });

  test("resolves Google Gemini via GOOGLE_API_KEY and Gemini OAuth", async () => {
    const viaKey = await resolvePiProviderAuth({
      provider: "gemini",
      model: "gemini-2.0-flash",
      env: { GOOGLE_API_KEY: "AIza-test-key" },
    });
    expect(viaKey.provider).toBe("google");
    expect(viaKey.apiKey).toBe("AIza-test-key");
    expect(viaKey.authMethod).toBe("api_key");
    expect(viaKey.authSource).toBe("GOOGLE_API_KEY");
    expect(viaKey.model.api).toBe("google-generative-ai");

    const viaOAuth = await resolvePiProviderAuth({
      provider: "google",
      env: { GOOGLE_OAUTH_TOKEN: "ya29.gemini-oauth" },
    });
    expect(viaOAuth.provider).toBe("google");
    expect(viaOAuth.apiKey).toBeUndefined();
    expect(viaOAuth.model.headers?.Authorization).toBe(
      "Bearer ya29.gemini-oauth",
    );
    expect(viaOAuth.authMethod).toBe("oauth");
    expect(viaOAuth.authSource).toBe("GOOGLE_OAUTH_TOKEN");
  });

  test("throws PiProviderAuthError when unregistered Google OAuth credentials are passed", async () => {
    await expect(
      resolvePiProviderAuth({
        provider: "google",
        oauthCredentials: {
          google: {
            refresh: "r",
            access: "a",
            expires: Date.now() + 60_000,
          },
        },
        env: {},
      }),
    ).rejects.toBeInstanceOf(PiProviderAuthError);
  });

  test("resolves OpenAI via OPENAI_API_KEY and falls back to ChatGPT / Codex OAuth", async () => {
    const viaKey = await resolvePiProviderAuth({
      provider: "openai",
      model: "gpt-4.1",
      env: { OPENAI_API_KEY: "sk-openai-test" },
    });
    expect(viaKey.provider).toBe("openai");
    expect(viaKey.apiKey).toBe("sk-openai-test");
    expect(viaKey.authMethod).toBe("api_key");
    expect(viaKey.authSource).toBe("OPENAI_API_KEY");

    const viaCodexOAuth = await resolvePiProviderAuth({
      provider: "openai",
      env: { CHATGPT_OAUTH_TOKEN: "chatgpt-oauth-jwt" },
    });
    expect(viaCodexOAuth.provider).toBe("openai-codex");
    expect(viaCodexOAuth.apiKey).toBe("chatgpt-oauth-jwt");
    expect(viaCodexOAuth.authMethod).toBe("oauth");
    expect(viaCodexOAuth.authSource).toBe("CHATGPT_OAUTH_TOKEN");
    expect(viaCodexOAuth.model.api).toBe("openai-codex-responses");
  });

  test("resolves OpenRouter via OPENROUTER_API_KEY", async () => {
    const resolved = await resolvePiProviderAuth({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4.5",
      env: { OPENROUTER_API_KEY: "sk-or-v1-test" },
    });

    expect(resolved.provider).toBe("openrouter");
    expect(resolved.apiKey).toBe("sk-or-v1-test");
    expect(resolved.authMethod).toBe("api_key");
    expect(resolved.authSource).toBe("OPENROUTER_API_KEY");
    expect(resolved.model.api).toBe("openai-completions");
    expect(resolved.model.id).toBe("anthropic/claude-sonnet-4.5");
  });

  test("resolves Ollama locally without requiring an API key and never leaks OPENAI_API_KEY", async () => {
    const resolved = await resolvePiProviderAuth({
      provider: "ollama",
      model: "llama3.2",
      env: {
        OLLAMA_HOST: "http://127.0.0.1:11434",
        OPENAI_API_KEY: "sk-openai-must-never-go-to-ollama",
      },
    });

    expect(resolved.provider).toBe("ollama");
    expect(resolved.apiKey).toBe("ollama");
    expect(resolved.authMethod).toBe("local");
    expect(resolved.baseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(resolved.model.api).toBe("openai-completions");
    expect(resolved.model.id).toBe("llama3.2");
  });

  test("M3: explicit OpenAI model selection with an OpenAI API key stays on openai instead of hijacking to openai-codex", async () => {
    const resolved = await resolvePiProviderAuth({
      provider: "openai",
      model: "gpt-4.1",
      apiKey: "sk-openai-direct-key",
      env: {},
      resolveWebOAuthToken: async (p) =>
        p === "openai-codex" ? { accessToken: "codex-oauth-token" } : null,
    });
    expect(resolved.provider).toBe("openai");
    expect(resolved.apiKey).toBe("sk-openai-direct-key");
    expect(resolved.authMethod).toBe("api_key");
    expect(resolved.modelId).toBe("gpt-4.1");
  });

  test("resolves custom OPENAI_BASE_URL using openai-completions without requiring a key", async () => {
    const resolved = await resolvePiProviderAuth({
      provider: "openai",
      model: "qwen2.5-coder",
      env: { OPENAI_BASE_URL: "http://localhost:8000" },
    });

    expect(resolved.provider).toBe("openai");
    expect(resolved.apiKey).toBe("local");
    expect(resolved.authMethod).toBe("local");
    expect(resolved.baseUrl).toBe("http://localhost:8000/v1");
    expect(resolved.model.api).toBe("openai-completions");
  });

  test("respects SUPABOTS_PROVIDER / SUPABOTS_MODEL with BOT_* fallbacks and auto-inference", async () => {
    const botosEnv = await resolvePiProviderAuth({
      env: {
        SUPABOTS_PROVIDER: "openrouter",
        SUPABOTS_MODEL: "google/gemini-2.5-flash",
        OPENROUTER_API_KEY: "sk-or-test",
      },
    });
    expect(botosEnv.provider).toBe("openrouter");
    expect(botosEnv.modelId).toBe("google/gemini-2.5-flash");

    const inferred = await resolvePiProviderAuth({
      env: { GEMINI_API_KEY: "AIza-inferred" },
    });
    expect(inferred.provider).toBe("google");
    expect(inferred.authSource).toBe("GEMINI_API_KEY");
  });

  test("throws PiProviderAuthError when credentials are missing", async () => {
    await expect(
      resolvePiProviderAuth({ provider: "anthropic", env: {} }),
    ).rejects.toBeInstanceOf(PiProviderAuthError);

    await expect(
      resolvePiProviderAuth({ provider: "openrouter", env: {} }),
    ).rejects.toBeInstanceOf(PiProviderAuthError);
  });

  test("resolvePiModel honors custom base URLs for known catalog models", () => {
    const model = resolvePiModel("openai", "gpt-4.1", {
      env: { OPENAI_BASE_URL: "https://proxy.example.com" },
    });
    expect(model.baseUrl).toBe("https://proxy.example.com/v1");
    expect(model.api).toBe("openai-completions");

    // Anthropic SDK appends `/v1/messages` itself, so ANTHROPIC_BASE_URL must strip trailing slashes and `/v1`.
    const anthropicWithV1 = resolvePiModel(
      "anthropic",
      "claude-3-7-sonnet-20250219",
      {
        env: { ANTHROPIC_BASE_URL: "https://anthropic-proxy.example.com/v1/" },
      },
    );
    expect(anthropicWithV1.baseUrl).toBe("https://anthropic-proxy.example.com");

    const anthropicRoot = resolvePiModel(
      "anthropic",
      "claude-3-7-sonnet-20250219",
      {
        env: { ANTHROPIC_BASE_URL: "https://anthropic-proxy.example.com/" },
      },
    );
    expect(anthropicRoot.baseUrl).toBe("https://anthropic-proxy.example.com");
  });

  test("resolves Web OAuth tokens across Google, OpenRouter, GitHub Copilot, OpenAI Codex, and Anthropic", async () => {
    const google = await resolvePiProviderAuth({
      provider: "google",
      env: {},
      resolveWebOAuthToken: async (p) =>
        p === "google"
          ? {
              accessToken: "ya29.web-oauth-token",
              quotaProject: "proj-123",
            }
          : null,
    });
    expect(google.provider).toBe("google");
    expect(google.apiKey).toBeUndefined();
    expect(google.authMethod).toBe("oauth");
    expect(google.authSource).toBe("web_oauth:google");
    expect(google.model.headers?.Authorization).toBe(
      "Bearer ya29.web-oauth-token",
    );
    expect(google.model.headers?.["x-goog-user-project"]).toBe("proj-123");

    const openrouter = await resolvePiProviderAuth({
      provider: "openrouter",
      env: {},
      resolveWebOAuthToken: async (p) =>
        p === "openrouter" ? { accessToken: "sk-or-v1-oauth" } : null,
    });
    expect(openrouter.apiKey).toBe("sk-or-v1-oauth");
    expect(openrouter.authMethod).toBe("oauth");
    expect(openrouter.authSource).toBe("web_oauth:openrouter");

    const copilot = await resolvePiProviderAuth({
      provider: "github-copilot",
      env: {},
      resolveWebOAuthToken: async (p) =>
        p === "github-copilot"
          ? {
              accessToken: "copilot-token-xyz",
              baseUrl: "https://copilot-api.enterprise.example.com",
            }
          : null,
    });
    expect(copilot.provider).toBe("github-copilot");
    expect(copilot.apiKey).toBe("copilot-token-xyz");
    expect(copilot.baseUrl).toBe("https://copilot-api.enterprise.example.com");
    expect(copilot.authMethod).toBe("oauth");
    expect(copilot.authSource).toBe("web_oauth:github-copilot");

    const codex = await resolvePiProviderAuth({
      provider: "openai",
      env: {},
      resolveWebOAuthToken: async (p) =>
        p === "openai-codex" ? { accessToken: "codex-web-oauth" } : null,
    });
    expect(codex.provider).toBe("openai-codex");
    expect(codex.apiKey).toBe("codex-web-oauth");
    expect(codex.authSource).toBe("web_oauth:openai-codex");

    const anthropic = await resolvePiProviderAuth({
      provider: "anthropic",
      env: {},
      resolveWebOAuthToken: async (p) =>
        p === "anthropic" ? { accessToken: "sk-ant-oat01-web" } : null,
    });
    expect(anthropic.apiKey).toBe("sk-ant-oat01-web");
    expect(anthropic.authMethod).toBe("oauth");
    expect(anthropic.authSource).toBe("web_oauth:anthropic");
  });

  test("resolves OpenCode and OpenCode Go via OPENCODE_API_KEY and catalog models", async () => {
    const oc = await resolvePiProviderAuth({
      provider: "opencode",
      model: "claude-sonnet-4-5",
      env: { OPENCODE_API_KEY: "oc-test-key" },
    });
    expect(oc.provider).toBe("opencode");
    expect(oc.apiKey).toBe("oc-test-key");
    expect(oc.authMethod).toBe("api_key");
    expect(oc.authSource).toBe("OPENCODE_API_KEY");
    expect(oc.model.provider).toBe("opencode");

    const ocGo = await resolvePiProviderAuth({
      provider: "opencode-go",
      model: "glm-5",
      env: { OPENCODE_API_KEY: "oc-shared-key" },
    });
    expect(ocGo.provider).toBe("opencode-go");
    expect(ocGo.apiKey).toBe("oc-shared-key");
    expect(ocGo.model.provider).toBe("opencode-go");
  });

  test("M10: Vault-connected Web OAuth takes precedence over explicit/Vault and env API keys", async () => {
    const google = await resolvePiProviderAuth({
      provider: "google",
      apiKey: "AIza-vault-or-env-key",
      env: { GEMINI_API_KEY: "AIza-env-key" },
      resolveWebOAuthToken: async (p) =>
        p === "google"
          ? { accessToken: "ya29.vault-oauth", quotaProject: "gcp-proj" }
          : null,
    });
    expect(google.authMethod).toBe("oauth");
    expect(google.authSource).toBe("web_oauth:google");
    expect(google.webOAuthProvider).toBe("google");
    expect(google.apiKey).toBeUndefined();
    expect(google.model.headers?.Authorization).toBe("Bearer ya29.vault-oauth");

    const openai = await resolvePiProviderAuth({
      provider: "openai",
      apiKey: "sk-vault-openai",
      env: { OPENAI_API_KEY: "sk-env-openai" },
      resolveWebOAuthToken: async (p) =>
        p === "openai-codex" ? { accessToken: "codex-vault-oauth" } : null,
    });
    expect(openai.provider).toBe("openai-codex");
    expect(openai.authMethod).toBe("oauth");
    expect(openai.authSource).toBe("web_oauth:openai-codex");
    expect(openai.apiKey).toBe("codex-vault-oauth");

    const anthropic = await resolvePiProviderAuth({
      provider: "anthropic",
      apiKey: "sk-ant-api03-vault",
      env: { ANTHROPIC_API_KEY: "sk-ant-api03-env" },
      resolveWebOAuthToken: async (p) =>
        p === "anthropic" ? { accessToken: "sk-ant-oat01-vault" } : null,
    });
    expect(anthropic.authMethod).toBe("oauth");
    expect(anthropic.authSource).toBe("web_oauth:anthropic");
    expect(anthropic.apiKey).toBe("sk-ant-oat01-vault");

    const openrouter = await resolvePiProviderAuth({
      provider: "openrouter",
      apiKey: "sk-or-explicit",
      env: { OPENROUTER_API_KEY: "sk-or-env" },
      resolveWebOAuthToken: async (p) =>
        p === "openrouter" ? { accessToken: "sk-or-oauth-minted" } : null,
    });
    expect(openrouter.authMethod).toBe("oauth");
    expect(openrouter.authSource).toBe("web_oauth:openrouter");
    expect(openrouter.apiKey).toBe("sk-or-oauth-minted");
  });

  test("B1: runtimeModelForEnvironment and buildAgents wire google (OAuth), openrouter, github-copilot, and opencode without falling back to openai", async () => {
    const pkgModel = { provider: "openai" as const, defaultModel: "gpt-4.1" };
    expect(
      runtimeModelForEnvironment(pkgModel, { SUPABOTS_PROVIDER: "google" }),
    ).toMatchObject({
      provider: "google",
      defaultModel: defaultPiModelFor("google"),
    });
    expect(
      runtimeModelForEnvironment(pkgModel, { SUPABOTS_PROVIDER: "openrouter" }),
    ).toMatchObject({
      provider: "openrouter",
      defaultModel: defaultPiModelFor("openrouter"),
    });
    expect(
      runtimeModelForEnvironment(pkgModel, {
        SUPABOTS_PROVIDER: "github-copilot",
      }),
    ).toMatchObject({
      provider: "github-copilot",
      defaultModel: defaultPiModelFor("github-copilot"),
    });
    expect(
      runtimeModelForEnvironment(pkgModel, { SUPABOTS_PROVIDER: "opencode" }),
    ).toMatchObject({
      provider: "opencode",
      defaultModel: defaultPiModelFor("opencode"),
    });

    const recorded: Array<{ url: string; headers: Record<string, string> }> =
      [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = String(input);
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
      recorded.push({ url, headers });

      if (url.includes("streamGenerateContent")) {
        const sse = `data: ${JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "hello-google" }] },
              finishReason: "STOP",
            },
          ],
        })}\n\n`;
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      // OpenAI-compatible SSE for openrouter / github-copilot / opencode
      const sse =
        `data: ${JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "test-model",
          choices: [
            {
              index: 0,
              delta: { role: "assistant", content: "hello-compat" },
              finish_reason: null,
            },
          ],
        })}\n\n` +
        `data: ${JSON.stringify({
          id: "chatcmpl-1",
          object: "chat.completion.chunk",
          created: 1,
          model: "test-model",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        })}\n\n` +
        "data: [DONE]\n\n";
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    try {
      const bot: RegisteredAgent = {
        id: "bot-1",
        name: "Helper",
        type: "built_in",
        systemPrompt: "Be helpful.",
      };
      const runInput: RunAgentInput = {
        threadId: "t-b1",
        runId: "r-b1",
        messages: [{ id: "m-1", role: "user", content: "hi" }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      };

      // 1. Google Gemini OAuth through buildAgents
      recorded.length = 0;
      const googleAgents = await buildAgents(
        [bot],
        { provider: "google", defaultModel: "gemini-2.5-flash" },
        null,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (p) =>
          p === "google" ? { accessToken: "ya29.b1-e2e-token" } : null,
      );
      const googleEvents = await lastValueFrom(
        googleAgents["bot-1"]!.run(runInput).pipe(toArray()),
      );
      expect(googleEvents.some((e) => e.type === EventType.RUN_FINISHED)).toBe(
        true,
      );
      expect(recorded[0]?.url).toContain("generativelanguage.googleapis.com");
      expect(recorded[0]?.headers.authorization).toBe(
        "Bearer ya29.b1-e2e-token",
      );

      // 2. OpenRouter through buildAgents
      recorded.length = 0;
      const orAgents = await buildAgents(
        [bot],
        { provider: "openrouter", defaultModel: "openai/gpt-4.1" },
        "sk-or-b1-key",
      );
      const orEvents = await lastValueFrom(
        orAgents["bot-1"]!.run(runInput).pipe(toArray()),
      );
      expect(orEvents.some((e) => e.type === EventType.RUN_FINISHED)).toBe(
        true,
      );
      expect(recorded[0]?.url).toContain("openrouter.ai");
      expect(recorded[0]?.headers.authorization).toBe("Bearer sk-or-b1-key");

      // 3. GitHub Copilot through buildAgents
      recorded.length = 0;
      const ghAgents = await buildAgents(
        [bot],
        { provider: "github-copilot", defaultModel: "gpt-4o" },
        null,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        async (p) =>
          p === "github-copilot" ? { accessToken: "gh-copilot-b1" } : null,
      );
      const ghEvents = await lastValueFrom(
        ghAgents["bot-1"]!.run(runInput).pipe(toArray()),
      );
      expect(ghEvents.some((e) => e.type === EventType.RUN_FINISHED)).toBe(
        true,
      );
      expect(recorded[0]?.url).toContain("githubcopilot.com");
      expect(recorded[0]?.headers.authorization).toBe("Bearer gh-copilot-b1");

      // 4. OpenCode through buildAgents
      recorded.length = 0;
      const ocAgents = await buildAgents(
        [bot],
        { provider: "opencode", defaultModel: "gpt-5.1-codex" },
        "oc-b1-key",
      );
      const ocEvents = await lastValueFrom(
        ocAgents["bot-1"]!.run(runInput).pipe(toArray()),
      );
      expect(ocEvents.some((e) => e.type === EventType.RUN_FINISHED)).toBe(
        true,
      );
      expect(recorded[0]?.url).toContain("opencode.ai");
      expect(recorded[0]?.headers.authorization).toBe("Bearer oc-b1-key");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("M4: re-resolves live refreshed Web OAuth token per LLM request across multi-turn tool loops", async () => {
    let tokenSeq = 0;
    const seenAuthHeaders: string[] = [];
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get("authorization") ?? "");
      if (seenAuthHeaders.length === 1) {
        const sse = `data: ${JSON.stringify({
          candidates: [
            {
              content: {
                role: "model",
                parts: [
                  {
                    functionCall: {
                      id: "call-1",
                      name: "ping",
                      args: {},
                    },
                  },
                ],
              },
              finishReason: "STOP",
            },
          ],
        })}\n\n`;
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      const sse = `data: ${JSON.stringify({
        candidates: [
          {
            content: { role: "model", parts: [{ text: "done-v2" }] },
            finishReason: "STOP",
          },
        ],
      })}\n\n`;
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;

    try {
      const agent = new PiAgUiAgent({
        agentId: "refresh-bot",
        provider: "google",
        model: "gemini-2.5-flash",
        resolveWebOAuthToken: async (p) => {
          if (p !== "google") return null;
          tokenSeq += 1;
          return { accessToken: `ya29.token-v${tokenSeq}` };
        },
        tools: [
          {
            name: "ping",
            description: "Ping",
            parameters: { type: "object", properties: {} },
            execute: async () => "pong",
          },
        ],
      });

      const events = await lastValueFrom(
        agent
          .run({
            threadId: "t-m4",
            runId: "r-m4",
            messages: [{ id: "u-1", role: "user", content: "run ping" }],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          })
          .pipe(toArray()),
      );
      expect(events.some((e) => e.type === EventType.RUN_FINISHED)).toBe(true);
      expect(seenAuthHeaders).toHaveLength(2);
      expect(seenAuthHeaders[0]).not.toBe(seenAuthHeaders[1]);
      expect(seenAuthHeaders[1]).toBe(`Bearer ya29.token-v${tokenSeq}`);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("M2 + M8 + M9: streamGoogleOAuth handles promptFeedback blocks, unknown finishReason, error scrubbing, thinkingConfig, and tool-result images", async () => {
    const originalFetch = globalThis.fetch;
    const baseModel = {
      id: "gemini-2.5-flash",
      name: "Gemini 2.5 Flash",
      api: "google-generative-ai",
      provider: "google",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1_000_000,
      maxTokens: 8192,
      headers: { Authorization: "Bearer ya29.test" },
    } as Model<"google-generative-ai">;

    const minimalContext: Context = {
      systemPrompt: "Sys",
      messages: [
        { role: "user", content: "describe image", timestamp: 1 },
        {
          role: "toolResult",
          toolCallId: "tc-1",
          toolName: "capture",
          isError: false,
          timestamp: 2,
          content: [
            { type: "text", text: "captured" },
            { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
          ],
        },
      ],
    };

    try {
      // M9: thinkingConfig + tool-result images (Gemini 2.5 sends follow-up user image turn)
      let capturedBody: Record<string, unknown> | null = null;
      globalThis.fetch = (async (
        _url: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: { role: "model", parts: [{ text: "ok" }] },
                finishReason: "STOP",
              },
            ],
          })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }) as unknown as typeof fetch;

      const s1 = streamGoogleOAuth(baseModel, minimalContext, {
        reasoning: "high",
      });
      const r1 = await s1.result();
      expect(r1.stopReason).toBe("stop");
      const genCfg = (capturedBody as Record<string, unknown> | null)
        ?.generationConfig as Record<string, unknown>;
      expect(genCfg?.thinkingConfig).toEqual({
        includeThoughts: true,
        thinkingBudget: 24576,
      });
      const contents = (capturedBody as Record<string, unknown> | null)
        ?.contents as Array<{
        role: string;
        parts: Array<Record<string, unknown>>;
      }>;
      const imageTurn = contents.find(
        (c) =>
          c.role === "user" &&
          c.parts.some(
            (p) =>
              (p.inlineData as { mimeType?: string } | undefined)?.mimeType ===
              "image/png",
          ),
      );
      expect(imageTurn).toBeTruthy();

      // M8: promptFeedback.blockReason fails cleanly instead of returning empty "stop"
      globalThis.fetch = (async () =>
        new Response(
          `data: ${JSON.stringify({
            promptFeedback: {
              blockReason: "SAFETY",
              blockReasonMessage: "Blocked by safety filter",
            },
          })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        )) as unknown as typeof fetch;
      const r2 = await streamGoogleOAuth(baseModel, minimalContext).result();
      expect(r2.stopReason).toBe("error");
      expect(r2.errorMessage).toContain("SAFETY");

      // M8: unknown/missing finishReason treated as "error", not "stop"
      globalThis.fetch = (async () =>
        new Response(
          `data: ${JSON.stringify({
            candidates: [
              {
                content: { role: "model", parts: [{ text: "partial" }] },
                finishReason: "RECITATION",
              },
            ],
          })}\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        )) as unknown as typeof fetch;
      const r3 = await streamGoogleOAuth(baseModel, minimalContext).result();
      expect(r3.stopReason).toBe("error");
      expect(r3.errorMessage).toContain("RECITATION");

      // M2: HTTP error body containing access_token / Bearer secret is sanitized
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                'Auth failed for Bearer ya29.SUPER_SECRET_TOKEN {"access_token":"ya29.ANOTHER_SECRET"}',
            },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch;
      const r4 = await createGoogleOAuthStreamFn()(
        baseModel,
        minimalContext,
      ).result();
      expect(r4.stopReason).toBe("error");
      expect(r4.errorMessage).not.toContain("SUPER_SECRET_TOKEN");
      expect(r4.errorMessage).not.toContain("ANOTHER_SECRET");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("M6: PiAgUiAgent maps Claude 'max' thinkingLevel to 'xhigh' instead of 'off'", async () => {
    let seenReasoning: string | undefined;
    const { createAssistantMessageEventStream } = await import(
      "@mariozechner/pi-ai"
    );
    const agent = new PiAgUiAgent({
      agentId: "claude-max-bot",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      apiKey: "sk-ant-api03-test",
      thinkingLevel: "max",
      streamFn: (_model, _context, options) => {
        seenReasoning = options?.reasoning;
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          stream.push({
            type: "done",
            reason: "stop",
            message: {
              role: "assistant",
              content: [{ type: "text", text: "ok" }],
              api: "anthropic-messages",
              provider: "anthropic",
              model: "claude-sonnet-4-5",
              usage: {
                input: 1,
                output: 1,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 2,
                cost: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  total: 0,
                },
              },
              stopReason: "stop",
              timestamp: Date.now(),
            },
          });
          stream.end();
        });
        return stream;
      },
    });
    const events = await lastValueFrom(
      agent
        .run({
          threadId: "t-m6",
          runId: "r-m6",
          messages: [{ id: "m-1", role: "user", content: "think hard" }],
          tools: [],
          context: [],
          state: {},
          forwardedProps: {},
        })
        .pipe(toArray()),
    );
    expect(events.some((e) => e.type === EventType.RUN_FINISHED)).toBe(true);
    expect(seenReasoning).toBe("xhigh");
  });

  test("synthesizes runnable Pi google-generative-ai descriptors for new Google models absent from pi-ai's static catalog", async () => {
    for (const modelId of [
      "gemini-helium",
      "gemini-4-neon",
      "gemini-4-hydrogen",
      "gemini-4-carbon",
      "gemini-4-argon",
      "gemini-3.8-flash",
    ]) {
      const model = resolvePiModel("google", modelId);
      expect(model).toMatchObject({
        id: modelId,
        api: "google-generative-ai",
        provider: "google",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        reasoning: true,
        input: ["text", "image"],
      });
      expect(model.contextWindow).toBeGreaterThanOrEqual(1_000_000);
      expect(model.maxTokens).toBeGreaterThanOrEqual(32_768);
    }

    // Legacy custom Google model IDs without "thinking" remain non-reasoning.
    expect(resolvePiModel("google", "gemini-2.0-flash-custom").reasoning).toBe(
      false,
    );

    // Works seamlessly via both Google API key and Google OAuth auth paths.
    const viaKey = await resolvePiProviderAuth({
      model: "google/gemini-helium",
      env: { GOOGLE_API_KEY: "AIza-helium-key" },
    });
    expect(viaKey.provider).toBe("google");
    expect(viaKey.modelId).toBe("gemini-helium");
    expect(viaKey.model.api).toBe("google-generative-ai");
    expect(viaKey.model.reasoning).toBe(true);
    expect(viaKey.apiKey).toBe("AIza-helium-key");

    const viaOAuth = await resolvePiProviderAuth({
      model: "google/gemini-4-neon",
      env: {},
      resolveWebOAuthToken: async (p) =>
        p === "google"
          ? { accessToken: "ya29.neon-oauth", quotaProject: "proj-neon" }
          : null,
    });
    expect(viaOAuth.provider).toBe("google");
    expect(viaOAuth.modelId).toBe("gemini-4-neon");
    expect(viaOAuth.model.api).toBe("google-generative-ai");
    expect(viaOAuth.model.reasoning).toBe(true);
    expect(viaOAuth.model.headers?.Authorization).toBe(
      "Bearer ya29.neon-oauth",
    );
    expect(viaOAuth.model.headers?.["x-goog-user-project"]).toBe("proj-neon");

    // omitDisabledThinking strips pi-ai's fallback thinkingBudget: 0 on next-gen Google models.
    const heliumModel = resolvePiModel("google", "gemini-helium");
    const patched = omitDisabledThinking(
      {
        model: "gemini-helium",
        contents: [],
        config: {
          maxOutputTokens: 4096,
          thinkingConfig: { thinkingBudget: 0 },
        },
      },
      heliumModel,
    ) as { config?: Record<string, unknown> };
    expect(patched?.config).toEqual({ maxOutputTokens: 4096 });

    // Legacy Gemini 2.5 keeps thinkingBudget: 0 intact.
    const flash25 = resolvePiModel("google", "gemini-2.5-flash");
    expect(
      omitDisabledThinking(
        {
          model: "gemini-2.5-flash",
          contents: [],
          config: { thinkingConfig: { thinkingBudget: 0 } },
        },
        flash25,
      ),
    ).toBeUndefined();
  });

  test("streamGoogleOAuth uses thinkingLevel and omits disabled thinkingBudget: 0 for gemini-helium and gemini-4-neon", async () => {
    const originalFetch = globalThis.fetch;
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: { role: "model", parts: [{ text: "ok" }] },
              finishReason: "STOP",
            },
          ],
        })}\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }) as unknown as typeof fetch;

    const context: Context = {
      systemPrompt: "Sys",
      messages: [
        { role: "user", content: "hello", timestamp: 1 },
        {
          role: "toolResult",
          toolCallId: "tc-next",
          toolName: "snap",
          isError: false,
          timestamp: 2,
          content: [
            { type: "text", text: "ok" },
            { type: "image", data: "aGVsbG8=", mimeType: "image/png" },
          ],
        },
      ],
    };

    try {
      const helium = {
        ...resolvePiModel("google", "gemini-helium"),
        headers: { Authorization: "Bearer ya29.test" },
      } as Model<"google-generative-ai">;
      const neon = {
        ...resolvePiModel("google", "gemini-4-neon"),
        headers: { Authorization: "Bearer ya29.test" },
      } as Model<"google-generative-ai">;

      // Reasoning off -> no thinkingBudget: 0 sent.
      await streamGoogleOAuth(helium, context).result();
      expect(
        (bodies[0]?.generationConfig as Record<string, unknown> | undefined)
          ?.thinkingConfig,
      ).toBeUndefined();
      // Next-gen Gemini embeds tool-result images directly in functionResponse.parts.
      const contents = bodies[0]?.contents as Array<{
        parts: Array<{ functionResponse?: { parts?: unknown[] } }>;
      }>;
      expect(
        contents.some((c) =>
          c.parts.some((p) => (p.functionResponse?.parts?.length ?? 0) > 0),
        ),
      ).toBe(true);

      // Reasoning on -> thinkingLevel used instead of thinkingBudget.
      await streamGoogleOAuth(helium, context, {
        reasoning: "minimal",
      }).result();
      expect(
        (bodies[1]?.generationConfig as Record<string, unknown> | undefined)
          ?.thinkingConfig,
      ).toEqual({ includeThoughts: true, thinkingLevel: "MINIMAL" });

      await streamGoogleOAuth(neon, context, { reasoning: "minimal" }).result();
      expect(
        (bodies[2]?.generationConfig as Record<string, unknown> | undefined)
          ?.thinkingConfig,
      ).toEqual({ includeThoughts: true, thinkingLevel: "LOW" });

      await streamGoogleOAuth(neon, context, { reasoning: "high" }).result();
      expect(
        (bodies[3]?.generationConfig as Record<string, unknown> | undefined)
          ?.thinkingConfig,
      ).toEqual({ includeThoughts: true, thinkingLevel: "HIGH" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
