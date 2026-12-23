import { describe, expect, test } from "bun:test";
import type { OAuthCredentials } from "@mariozechner/pi-ai";
import {
  normalizePiProvider,
  PiProviderAuthError,
  parseProviderAndModel,
  resolvePiModel,
  resolvePiProviderAuth,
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

  test("resolves Ollama locally without requiring an API key and normalizes base URL", async () => {
    const resolved = await resolvePiProviderAuth({
      provider: "ollama",
      model: "llama3.2",
      env: { OLLAMA_HOST: "http://127.0.0.1:11434" },
    });

    expect(resolved.provider).toBe("ollama");
    expect(resolved.apiKey).toBe("ollama");
    expect(resolved.authMethod).toBe("local");
    expect(resolved.baseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(resolved.model.api).toBe("openai-completions");
    expect(resolved.model.id).toBe("llama3.2");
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
});
