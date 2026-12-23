import { describe, expect, test } from "bun:test";
import { EventType, type RunAgentInput } from "@ag-ui/client";
import type { MiddlewareHandler } from "hono";
import { lastValueFrom, toArray } from "rxjs";
import { builtInModelFor } from "../src/admin/controls";
import {
  buildAgents,
  type RegisteredAgent,
  resolveModelForRun,
} from "../src/agent-builder";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { planModelForEnvironment } from "../src/agents/plan-model";
import { createApp } from "../src/app";
import type { AppVariables } from "../src/auth/guards";
import { createChatRoutes } from "../src/chat/routes";
import { CHAT_CSRF_HEADER, CHAT_CSRF_VALUE } from "../src/chat/types";
import { loadConfig } from "../src/config";
import {
  canonicalModelId,
  chatModelIds,
  createModelCatalogue,
  createModelRoutes,
  isModelUnavailableMessage,
  type ModelOption,
  modelLabel,
  modelsUrl,
  modelVendor,
  REFRESH_MS,
  reportModelRejected,
} from "../src/model-catalogue";
import { testEnvironment } from "./support/environment";

const KEY = "sk-proj-not-a-real-key-0123456789";

/** A provider answering one listing, counting how often it was asked. */
function provider(body: unknown, status = 200) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { fetcher, calls };
}

const openAIListing = (ids: string[]) => ({
  object: "list",
  data: ids.map((id, index) => ({ id, object: "model", created: index })),
});

describe("which of OpenAI's models a person can chat with", () => {
  test("keeps current chat models and drops everything else OpenAI lists", () => {
    const listed = [
      "gpt-5.5",
      "gpt-5.5-2026-04-23",
      "gpt-5.5-pro",
      "gpt-5.6-terra",
      "gpt-4o",
      "gpt-4o-mini",
      "gpt-4.1",
      "o4-mini",
      "o3",
      // Not chat models.
      "text-embedding-3-large",
      "gpt-image-2",
      "gpt-4o-mini-tts",
      "gpt-4o-transcribe",
      "gpt-realtime-2",
      "gpt-audio-mini",
      "whisper-1",
      "tts-1-hd",
      "omni-moderation-latest",
      "sora-2",
      "dall-e-3",
      "gpt-4o-search-preview",
      "o3-deep-research",
      "computer-use-preview",
      "gpt-live-1",
      "gpt-realtime-translate",
      "chatgpt-image-latest",
      // Chat models a Bot should not be put on.
      "gpt-5-chat-latest",
      "chat-latest",
      "gpt-5.3-codex",
      "gpt-3.5-turbo",
      "gpt-4",
      "gpt-4-turbo",
      "gpt-3.5-turbo-instruct",
      "babbage-002",
      "davinci-002",
      "o1",
      "o1-pro",
      // Dated snapshots of models already listed under their own name.
      "gpt-4o-2024-08-06",
      "gpt-4-0613",
    ];
    expect(chatModelIds(listed, { officialOpenAI: true })).toEqual([
      "gpt-5.5",
      "gpt-5.5-pro",
      "gpt-5.6-terra",
      "gpt-4o",
      "gpt-4o-mini",
      "gpt-4.1",
      "o4-mini",
      "o3",
    ]);
  });

  test("a gateway's list is its own choice, so only what can never chat is dropped", () => {
    // A router such as switchback lists exactly the models it routes, under its own names.
    expect(
      chatModelIds(
        [
          "openai/gpt-5.5",
          "anthropic/claude-sonnet-5-5",
          "fast",
          "llama3.3:70b",
          "text-embedding-3-small",
          "gpt-4o-2024-08-06",
        ],
        { officialOpenAI: false },
      ),
    ).toEqual([
      "openai/gpt-5.5",
      "anthropic/claude-sonnet-5-5",
      "fast",
      "llama3.3:70b",
      "gpt-4o-2024-08-06",
    ]);
  });
});

describe("what a model is called in the picker", () => {
  test("OpenAI's names read as names", () => {
    expect(modelLabel("gpt-5.6-terra")).toBe("GPT-5.6 Terra");
    expect(modelLabel("gpt-5.4-mini")).toBe("GPT-5.4 Mini");
    expect(modelLabel("gpt-4o")).toBe("GPT-4o");
    expect(modelLabel("gpt-5-pro")).toBe("GPT-5 Pro");
    expect(modelLabel("o4-mini")).toBe("o4-mini");
  });

  test("a gateway's own names are left as they are", () => {
    expect(modelLabel("openai/gpt-5.5")).toBe("openai/gpt-5.5");
    expect(modelLabel("fast")).toBe("fast");
  });
});

describe("who makes a model, for the mark beside it", () => {
  test("a bare name is matched on the vendor's families", () => {
    expect(modelVendor("gpt-5.5")).toBe("openai");
    expect(modelVendor("o4-mini")).toBe("openai");
    expect(modelVendor("claude-sonnet-5-5")).toBe("anthropic");
    expect(modelVendor("gemini-3.8-flash")).toBe("google");
    expect(modelVendor("grok-4.7")).toBe("xai");
    expect(modelVendor("llama3.3:70b")).toBe("meta");
  });

  test("a gateway's namespaced name says so outright", () => {
    expect(modelVendor("anthropic/claude-opus-5-5")).toBe("anthropic");
    expect(modelVendor("x-ai/grok-4")).toBe("xai");
    expect(modelVendor("meta-llama/llama-4")).toBe("meta");
    // OpenRouter's moving aliases carry a tilde before the vendor.
    expect(modelVendor("~openai/gpt-sol-latest")).toBe("openai");
  });

  test("an alias that names no family has no vendor", () => {
    expect(modelVendor("fast")).toBeUndefined();
  });
});

describe("where the listing is read from", () => {
  test("OpenAI's own API when no base URL is set", () => {
    expect(modelsUrl("openai", {})).toBe("https://api.openai.com/v1/models");
  });

  test("a gateway's base URL, with or without its version segment", () => {
    expect(
      modelsUrl("openai", { OPENAI_BASE_URL: "http://127.0.0.1:4011/v1/" }),
    ).toBe("http://127.0.0.1:4011/v1/models");
    expect(
      modelsUrl("openai", { OPENAI_BASE_URL: "http://127.0.0.1:4011" }),
    ).toBe("http://127.0.0.1:4011/v1/models");
  });

  test("Anthropic's own API, or its configured base", () => {
    expect(modelsUrl("anthropic", {})).toBe(
      "https://api.anthropic.com/v1/models?limit=1000",
    );
    expect(
      modelsUrl("anthropic", { ANTHROPIC_BASE_URL: "https://proxy.test/v1" }),
    ).toBe("https://proxy.test/v1/models?limit=1000");
  });

  test("Google's compatibility API, which ends in its own version path", () => {
    expect(
      modelsUrl("openai", {
        OPENAI_BASE_URL:
          "https://generativelanguage.googleapis.com/v1beta/openai/",
      }),
    ).toBe("https://generativelanguage.googleapis.com/v1beta/openai/models");
  });
});

/*
 * The listings below are the providers' own answers, captured on 2026-11-05 from OpenAI's, Anthropic's,
 * Google's and xAI's model endpoints, and models.dev's `api.json` cut down to those vendors' models.
 * See tests/fixtures/model-listings/.
 */
const FIXTURES = `${import.meta.dir}/fixtures/model-listings/`;
const fixture = (name: string) => Bun.file(FIXTURES + name).json();
const MODELS_DEV = "https://models.dev/api.json";

/**
 * The web as the catalogue sees it: each URL answers what its owner answers, and every request is
 * counted. A route can be swapped mid-test, which is how a provider ships or retires a model.
 */
function web(routes: Record<string, unknown>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const answers = new Map(Object.entries(routes));
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    calls.push({
      url: href,
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    const answer = answers.get(href);
    if (answer === undefined) return new Response("not found", { status: 404 });
    if (answer instanceof Response) return answer.clone();
    return Response.json(answer);
  }) as typeof fetch;
  return {
    fetcher,
    calls,
    set: (url: string, answer: unknown) => answers.set(url, answer),
    asked: (url: string) => calls.filter((call) => call.url === url).length,
  };
}

const efforts = (catalogue: { models: ModelOption[] }, id: string) =>
  catalogue.models.find((model) => model.id === id);

describe("the default and the thinking levels, from the providers' own data", () => {
  test("OpenAI: the middle of the current line is GPT-6.1 Terra, and models.dev says how each thinks", async () => {
    const { fetcher } = web({
      "https://api.openai.com/v1/models": await fixture("openai-models.json"),
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    const catalogue = createModelCatalogue({
      // The configured model is stale on purpose: the middle replaces it.
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
    });
    const read = await catalogue.read();
    expect(read.source).toBe("openai");
    expect(read.default).toBe("gpt-6.1-terra");
    expect(read.models[0]?.id).toBe("gpt-6.1-terra");
    expect(efforts(read, "gpt-6.1-terra")).toEqual({
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      provider: "openai",
      providerLabel: "OpenAI",
      vendor: "openai",
      efforts: ["none", "low", "medium", "high", "xhigh", "max"],
    });
    // GPT-6.1 Sol takes no `none`; GPT-4o is not a reasoning model and offers no effort at all.
    expect(efforts(read, "gpt-6.1-sol")?.efforts).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(efforts(read, "gpt-4o")).toEqual({
      id: "gpt-4o",
      label: "GPT-4o",
      provider: "openai",
      providerLabel: "OpenAI",
      vendor: "openai",
    });
    // Past its shutdown date in OpenAI's own listing would drop it; image, audio and codex never chat.
    const ids = read.models.map((model) => model.id);
    expect(ids).not.toContain("gpt-image-2");
    expect(ids).not.toContain("gpt-realtime-2");
    expect(ids).not.toContain("gpt-5.3-codex");
  });

  test("Anthropic: Sonnet is the middle line, and its efforts come from Anthropic's own listing", async () => {
    const { fetcher, calls } = web({
      "https://api.anthropic.com/v1/models?limit=1000": await fixture(
        "anthropic-models.json",
      ),
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    const catalogue = createModelCatalogue({
      model: { provider: "anthropic", defaultModel: "claude-sonnet-4-6" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
    });
    const read = await catalogue.read();
    expect(read.source).toBe("anthropic");
    expect(read.default).toBe("claude-sonnet-5-5");
    expect(efforts(read, "claude-sonnet-5-5")).toEqual({
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      provider: "anthropic",
      providerLabel: "Anthropic",
      vendor: "anthropic",
      efforts: ["low", "medium", "high", "xhigh", "max"],
    });
    // Anthropic says Sonnet 4.6 takes no `xhigh`, and Haiku 4.5 no effort at all.
    expect(efforts(read, "claude-sonnet-4-6")?.efforts).toEqual([
      "low",
      "medium",
      "high",
      "max",
    ]);
    expect(efforts(read, "claude-haiku-4-5-20251001")).toEqual({
      id: "claude-haiku-4-5-20251001",
      label: "Claude Haiku 4.5",
      provider: "anthropic",
      providerLabel: "Anthropic",
      vendor: "anthropic",
    });
    const asked = calls.find((call) => call.url.includes("anthropic.com"));
    expect(asked?.headers["x-api-key"]).toBe(KEY);
    expect(asked?.headers["anthropic-version"]).toBe("2023-06-01");
  });

  test("Google, through its OpenAI-compatible API: Flash is the middle, and what cannot chat is left out", async () => {
    const base = "https://generativelanguage.googleapis.com/v1beta/openai/";
    const { fetcher } = web({
      [`${base}models`]: await fixture("gemini-openai-models.json"),
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gemini-2.5-flash" },
      apiKey: async () => KEY,
      environment: { OPENAI_BASE_URL: base, BOT_MODEL: "gemini-2.5-flash" },
      fetch: fetcher,
    });
    const read = await catalogue.read();
    expect(read.source).toBe("google");
    expect(read.default).toBe("gemini-3.8-flash");
    expect(efforts(read, "gemini-3.8-flash")).toEqual({
      id: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      provider: "google",
      providerLabel: "Google Gemini",
      vendor: "google",
      efforts: ["low", "medium", "high"],
    });
    const ids = read.models.map((model) => model.id);
    // Google's own `models/` prefix is dropped: the bare name is what a run sends.
    expect(ids.every((id) => !id.startsWith("models/"))).toBe(true);
    for (const never of [
      "gemini-2.5-flash-preview-tts",
      "gemini-3.1-flash-image",
      "lyria-3.5",
      "gemini-embedding-2",
      "gemini-3.8-live",
      "gemini-robotics-er-2-preview",
      "deep-research-preview-04-2026",
      "antigravity-preview-latest",
      "nano-banana-pro-preview",
    ])
      expect(ids).not.toContain(never);
  });

  test("xAI: lists current Grok models and omits unsupported reasoning_effort controls", async () => {
    const { fetcher, calls } = web({
      "https://api.x.ai/v1/language-models": await fixture(
        "xai-language-models.json",
      ),
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "grok-4.5" },
      apiKey: async () => KEY,
      environment: {
        OPENAI_BASE_URL: "https://api.x.ai/v1",
        BOT_MODEL: "grok-4.5",
      },
      fetch: fetcher,
    });
    const read = await catalogue.read();
    expect(read.source).toBe("xai");
    // One current line (Grok), so its newest.
    expect(read.default).toBe("grok-4.7");
    // M6: pi-ai 0.73.1 sets supportsReasoningEffort: false for Grok, so efforts are omitted.
    expect(efforts(read, "grok-4.7")).toEqual({
      id: "grok-4.7",
      label: "Grok 4.7",
      provider: "xai",
      providerLabel: "xAI",
      vendor: "xai",
    });
    expect(efforts(read, "grok-4.3")?.efforts).toBeUndefined();
    expect(efforts(read, "grok-4.3")?.defaultEffort).toBeUndefined();
    const ids = read.models.map((model) => model.id);
    expect(ids).not.toContain("grok-imagine-video-1.5");
    expect(ids).not.toContain("grok-4.20-multi-agent-0309");
    expect(
      calls.find((call) => call.url.includes("x.ai"))?.headers.authorization,
    ).toBe(`Bearer ${KEY}`);
  });

  test("a ChatGPT plan lists what its harness says the plan can use, with the plan's own efforts", async () => {
    const harness = "http://agent-harness:4206/";
    const { fetcher, calls } = web({
      "http://agent-harness:4206/models": {
        object: "list",
        data: [
          {
            id: "gpt-6.1-terra",
            label: "GPT-6.1 Terra",
            efforts: ["low", "medium", "high", "xhigh"],
            default_effort: "medium",
            priority: 1,
          },
          {
            id: "gpt-6.1-sol",
            label: "GPT-6.1 Sol",
            efforts: ["low", "medium", "high", "xhigh"],
            default_effort: "medium",
            priority: 2,
          },
          {
            id: "gpt-6-luna",
            label: "GPT-6 Luna",
            efforts: ["low", "medium", "high"],
            default_effort: "low",
            priority: 3,
          },
        ],
      },
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    const catalogue = createModelCatalogue({
      model: {
        provider: "openai",
        defaultModel: "gpt-5.5",
        plan: {
          provider: "chatgpt",
          endpoint: new URL(harness),
          token: "managed-token",
        },
      },
      apiKey: async () => null,
      environment: {},
      fetch: fetcher,
    });
    const read = await catalogue.read();
    expect(read.source).toBe("chatgpt");
    // Never gpt-5.5, which the plan does not offer: the middle of what it does.
    expect(read.default).toBe("gpt-6.1-terra");
    expect(read.models.map((model) => model.id)).not.toContain("gpt-5.5");
    expect(efforts(read, "gpt-6-luna")).toMatchObject({
      efforts: ["low", "medium", "high"],
      defaultEffort: "low",
    });
    expect(
      calls.find((call) => call.url.includes("agent-harness"))?.headers[
        "x-openbot-agent-token"
      ],
    ).toBe("managed-token");
    // A run on the default is sent the plan's model, never the stale configured one.
    expect(await catalogue.choose(null)).toEqual({
      model: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      listed: true,
    });
  });

  /*
   * The environment OpenBot Desktop writes for a Claude plan, turned into the plan the way the server
   * does at boot. `plan.token` is MANAGED_AGENT_TOKEN, the harness's own secret: sent to Anthropic as
   * the bearer, the listing came back 401 and no Claude plan ever had a model picker.
   */
  const OAUTH = "synthetic-claude-plan-oauth-token";
  const MANAGED = "managed-agent-token-for-the-harness-only";
  const claudePlanEnvironment = {
    CLAUDE_CODE_OAUTH_TOKEN: OAUTH,
    PICKED_HARNESS_IMAGE: "ghcr.io/copilotkit/openbot-agent-claude-sdk:1.0.0",
    PICKED_HARNESS_URL: "http://agent-harness:4206",
    MANAGED_AGENT_TOKEN: MANAGED,
  };

  /** Anthropic as it answers a bearer: the listing for the plan's OAuth token, 401 for anything else. */
  async function anthropicForPlan() {
    const listing = await fixture("anthropic-models.json");
    const site = web({ [MODELS_DEV]: await fixture("models-dev-api.json") });
    const fetcher = (async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const answer = await site.fetcher(url, init);
      if (!String(url).startsWith("https://api.anthropic.com/")) return answer;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      return headers.authorization === `Bearer ${OAUTH}` &&
        headers["anthropic-beta"]?.includes("oauth-2025-04-20")
        ? Response.json(listing)
        : Response.json(
            {
              type: "error",
              error: {
                type: "authentication_error",
                message: "Invalid bearer token",
              },
            },
            { status: 401 },
          );
    }) as typeof fetch;
    return { fetcher, calls: site.calls };
  }

  test("a Claude plan's models are listed with the plan's OAuth token, so there is a model to pick", async () => {
    const plan = planModelForEnvironment(claudePlanEnvironment);
    const { fetcher, calls } = await anthropicForPlan();
    const lines: string[] = [];
    const catalogue = createModelCatalogue({
      model: { provider: "anthropic", defaultModel: "claude-sonnet-5-5", plan },
      apiKey: async () => null,
      environment: claudePlanEnvironment,
      fetch: fetcher,
      log: (line) => lines.push(line),
    });
    const read = await catalogue.read();
    expect(read.source).toBe("claude");
    // More than one model is what shows the conversation's model picker.
    expect(read.models.length).toBeGreaterThan(1);
    expect(read.default).toBe("claude-sonnet-5-5");
    expect(lines.filter((line) => line.includes("model-list"))).toEqual([]);
    const asked = calls.filter((call) => call.url.includes("anthropic.com"));
    expect(asked.length).toBeGreaterThan(0);
    for (const call of asked) {
      expect(call.headers.authorization).toBe(`Bearer ${OAUTH}`);
      expect(call.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
      expect(JSON.stringify(call.headers)).not.toContain(MANAGED);
    }
  });

  test("OpenBot's harness token never leaves for Anthropic, even where it is all there is", async () => {
    // A mis-written environment whose only token is the harness's own: nothing is asked at all.
    const environment = {
      ...claudePlanEnvironment,
      CLAUDE_CODE_OAUTH_TOKEN: MANAGED,
    };
    const plan = planModelForEnvironment(environment);
    const { fetcher, calls } = await anthropicForPlan();
    const lines: string[] = [];
    const catalogue = createModelCatalogue({
      model: { provider: "anthropic", defaultModel: "claude-sonnet-5-5", plan },
      apiKey: async () => null,
      environment,
      fetch: fetcher,
      log: (line) => lines.push(line),
    });
    await catalogue.read();
    for (const call of calls)
      expect(JSON.stringify(call.headers)).not.toContain(MANAGED);
    expect(calls.some((call) => call.url.includes("anthropic.com"))).toBe(
      false,
    );
    expect(lines).toContain(
      JSON.stringify({
        type: "model-list-unreadable",
        source: "claude",
        reason: "harness-token-elsewhere",
      }),
    );
  });

  /*
   * A Claude sign-in on the built-in Pi runtime: CLAUDE_CODE_OAUTH_TOKEN and no harness, so no plan
   * and the source is plain `anthropic`. Sent as `x-api-key` the token was refused with 401, nothing
   * was listed, and the deployment had no model to pick.
   */
  const builtInClaude = { CLAUDE_CODE_OAUTH_TOKEN: OAUTH };

  test("a Claude sign-in on the built-in runtime lists with its OAuth token as a bearer", async () => {
    expect(planModelForEnvironment(builtInClaude)).toBeUndefined();
    const { fetcher, calls } = await anthropicForPlan();
    const lines: string[] = [];
    const catalogue = createModelCatalogue({
      model: { provider: "anthropic", defaultModel: "claude-sonnet-5-5" },
      apiKey: async () => null,
      environment: builtInClaude,
      fetch: fetcher,
      log: (line) => lines.push(line),
    });
    const read = await catalogue.read();
    expect(read.source).toBe("anthropic");
    expect(read.choosable).toBe(true);
    expect(read.models.length).toBeGreaterThan(1);
    expect(lines.filter((line) => line.includes("model-list"))).toEqual([]);
    const asked = calls.filter((call) => call.url.includes("anthropic.com"));
    expect(asked.length).toBeGreaterThan(0);
    for (const call of asked) {
      expect(call.headers.authorization).toBe(`Bearer ${OAUTH}`);
      expect(call.headers["anthropic-beta"]).toBe("oauth-2025-04-20");
      expect(call.headers["x-api-key"]).toBeUndefined();
    }
  });

  test("a resolved key that is a Claude OAuth token goes as a bearer, an API key as x-api-key", async () => {
    const { fetcher, calls } = provider({ data: [] });
    for (const key of ["sk-ant-oat01-synthetic", "sk-ant-api03-synthetic"]) {
      calls.length = 0;
      await createModelCatalogue({
        model: { provider: "anthropic", defaultModel: "claude-sonnet-5-5" },
        apiKey: async () => key,
        environment: {},
        fetch: fetcher,
        capabilitiesUrl: null,
        log: () => undefined,
      }).read();
      const headers = calls[0]?.headers ?? {};
      if (key.includes("oat")) {
        expect(headers.authorization).toBe(`Bearer ${key}`);
        expect(headers["anthropic-beta"]).toBe("oauth-2025-04-20");
        expect(headers["x-api-key"]).toBeUndefined();
      } else {
        expect(headers["x-api-key"]).toBe(key);
        expect(headers.authorization).toBeUndefined();
      }
    }
  });

  test("a Claude sign-in on the built-in runtime that Anthropic will not list still picks among Claude's models", async () => {
    const { fetcher } = provider(
      { type: "error", error: { type: "authentication_error" } },
      401,
    );
    const lines: string[] = [];
    const read = await createModelCatalogue({
      model: { provider: "anthropic", defaultModel: "claude-sonnet-5-5" },
      apiKey: async () => null,
      environment: builtInClaude,
      fetch: fetcher,
      capabilitiesUrl: null,
      log: (line) => lines.push(line),
    }).read();
    expect(read.choosable).toBe(true);
    expect(read.models.map((model) => model.id).sort()).toEqual([
      "claude-haiku-5-5",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ]);
    expect(lines).toContain(
      JSON.stringify({ type: "model-list-fallback", source: "anthropic" }),
    );
  });

  test("an Anthropic API key that cannot list gets no Claude stand-ins", async () => {
    const { fetcher } = provider({ error: "down" }, 503);
    const read = await createModelCatalogue({
      model: { provider: "anthropic", defaultModel: "claude-sonnet-5-5" },
      apiKey: async () => "sk-ant-api03-synthetic",
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      log: () => undefined,
    }).read();
    expect(read.choosable).toBe(false);
  });

  test("a model nothing describes yet is still listed, on its own default effort", async () => {
    const listing = await fixture("openai-models.json");
    listing.data.push({
      id: "gpt-7-nova",
      object: "model",
      created: 1_800_000_000,
      owned_by: "system",
    });
    const { fetcher } = web({
      "https://api.openai.com/v1/models": listing,
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
    });
    const read = await catalogue.read();
    expect(read.models[0]).toEqual({
      id: "gpt-7-nova",
      label: "GPT-7 Nova",
      provider: "openai",
      providerLabel: "OpenAI",
      vendor: "openai",
    });
    // With no price it cannot be placed in the line, so the default stays where the data puts it.
    expect(read.default).toBe("gpt-6.1-terra");
    // Picked with an effort it does not declare, none is sent.
    expect(
      await catalogue.choose({ model: "gpt-7-nova", effort: "high" }),
    ).toEqual({ model: "gpt-7-nova", label: "GPT-7 Nova", listed: true });
  });

  test("without models.dev the provider's own data still applies, and the default is the configured model", async () => {
    const { fetcher } = web({
      "https://api.openai.com/v1/models": await fixture("openai-models.json"),
      [MODELS_DEV]: new Response("unavailable", { status: 503 }),
    });
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-6.1-terra" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      log: () => undefined,
    });
    const read = await catalogue.read();
    expect(read.default).toBe("gpt-6.1-terra");
    expect(read.choosable).toBe(true);
    expect(efforts(read, "gpt-6.1-terra")).toEqual({
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      provider: "openai",
      providerLabel: "OpenAI",
      vendor: "openai",
    });
  });

  test("models.dev can be turned off, and is then never asked", async () => {
    const { fetcher, asked } = web({
      "https://api.x.ai/v1/language-models": await fixture(
        "xai-language-models.json",
      ),
    });
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "grok-4.7" },
      apiKey: async () => KEY,
      environment: {
        OPENAI_BASE_URL: "https://api.x.ai/v1",
        BOT_MODEL: "grok-4.7",
        SUPABOTS_MODEL_CAPABILITIES_URL: "off",
      },
      fetch: fetcher,
    });
    const read = await catalogue.read();
    expect(asked(MODELS_DEV)).toBe(0);
    // xAI's own listing still names the Grok line without asking models.dev.
    expect(efforts(read, "grok-4.7")?.id).toBe("grok-4.7");
    expect(efforts(read, "grok-4.7")?.efforts).toBeUndefined();
  });
});

describe("whose model is the default", () => {
  async function openAIWith(model: { defaultModel: string; pinned?: boolean }) {
    const { fetcher } = web({
      "https://api.openai.com/v1/models": await fixture("openai-models.json"),
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    return createModelCatalogue({
      model: { provider: "openai", ...model },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
    });
  }

  test("a model the operator named stays the default while the credential lists it", async () => {
    const read = await (
      await openAIWith({ defaultModel: "gpt-6-sol", pinned: true })
    ).read();
    expect(read.default).toBe("gpt-6-sol");
  });

  test("nobody named one: the middle of the current line", async () => {
    // The package's own model is a fallback, not a choice anybody made.
    const read = await (
      await openAIWith({ defaultModel: "gpt-5.6-terra" })
    ).read();
    expect(read.default).toBe("gpt-6.1-terra");
  });

  test("a named model the credential does not list gives way to the middle", async () => {
    const read = await (
      await openAIWith({ defaultModel: "gpt-9-imaginary", pinned: true })
    ).read();
    expect(read.default).toBe("gpt-6.1-terra");
  });

  test("a ChatGPT plan named gpt-5.5, which it does not offer, lands on the plan's middle", async () => {
    const { fetcher } = web({
      "http://agent-harness:4206/models": {
        object: "list",
        data: [
          { id: "gpt-6.1-terra", efforts: ["low", "medium", "high"] },
          { id: "gpt-6.1-sol", efforts: ["low", "medium", "high"] },
          { id: "gpt-6-luna", efforts: ["low", "medium"] },
        ],
      },
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    const catalogue = createModelCatalogue({
      model: {
        provider: "openai",
        defaultModel: "gpt-5.5",
        pinned: true,
        plan: {
          provider: "chatgpt",
          endpoint: new URL("http://agent-harness:4206/"),
          token: "managed-token",
        },
      },
      apiKey: async () => null,
      environment: {},
      fetch: fetcher,
    });
    expect((await catalogue.read()).default).toBe("gpt-6.1-terra");
  });
});

describe("a run's model and effort", () => {
  async function openAI() {
    const { fetcher } = web({
      "https://api.openai.com/v1/models": await fixture("openai-models.json"),
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    return createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
    });
  }

  test("nothing picked: the default, and no effort, so the model thinks on its own default", async () => {
    expect(await (await openAI()).choose(null)).toEqual({
      model: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      listed: true,
    });
  });

  test("a pick and an effort the model takes are used", async () => {
    expect(
      await (await openAI()).choose({ model: "gpt-6.1-sol", effort: "xhigh" }),
    ).toEqual({
      model: "gpt-6.1-sol",
      label: "GPT-6.1 Sol",
      effort: "xhigh",
      listed: true,
    });
  });

  test("an effort the model does not take is never sent", async () => {
    // GPT-6.1 Sol takes no `none`, and GPT-4o takes no effort at all.
    expect(
      await (await openAI()).choose({ model: "gpt-6.1-sol", effort: "none" }),
    ).toEqual({ model: "gpt-6.1-sol", label: "GPT-6.1 Sol", listed: true });
    expect(
      await (await openAI()).choose({ model: "gpt-4o", effort: "high" }),
    ).toEqual({ model: "gpt-4o", label: "GPT-4o", listed: true });
  });

  /*
   * A routine runs with nobody watching, and models stop early more often at low and medium effort,
   * so with no effort picked it asks for high where the model takes it. The person's own pick still
   * wins, and a model that takes no effort is sent none.
   */
  test("a run nobody is watching thinks at high where the model takes it, unless the person picked", async () => {
    const catalogue = await openAI();
    expect(await catalogue.choose(null, "high")).toEqual({
      model: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      effort: "high",
      listed: true,
    });
    expect(
      await catalogue.choose({ model: "gpt-6.1-sol", effort: "low" }, "high"),
    ).toEqual({
      model: "gpt-6.1-sol",
      label: "GPT-6.1 Sol",
      effort: "low",
      listed: true,
    });
    expect(await catalogue.choose({ model: "gpt-4o" }, "high")).toEqual({
      model: "gpt-4o",
      label: "GPT-4o",
      listed: true,
    });
  });

  test("a model no longer offered falls back to the default, with an effort only if the default takes it", async () => {
    expect(
      await (await openAI()).choose({ model: "gpt-4-0613", effort: "max" }),
    ).toEqual({
      model: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      effort: "max",
      listed: true,
    });
  });
});

describe("keeping the list current without a release", () => {
  const LISTING = "https://api.openai.com/v1/models";

  async function provider() {
    const listing = await fixture("openai-models.json");
    const site = web({
      [LISTING]: listing,
      [MODELS_DEV]: await fixture("models-dev-api.json"),
    });
    let clock = 1_000_000_000_000;
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: site.fetcher,
      now: () => clock,
      log: () => undefined,
    });
    return {
      site,
      listing,
      catalogue,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  test("a run or a picker never asks the provider: one read at the start, then only the schedule", async () => {
    const { site, catalogue, advance } = await provider();
    await Promise.all([catalogue.read(), catalogue.read()]);
    for (let message = 0; message < 50; message += 1) {
      advance(60_000);
      await catalogue.choose({ model: "gpt-6.1-sol", effort: "high" });
      await catalogue.read();
    }
    // Fifty minutes of messages: still the one read.
    expect(site.asked(LISTING)).toBe(1);
    expect(site.asked(MODELS_DEV)).toBe(1);
  });

  test("a new model appears and a retired one disappears at the next refresh, and the default follows", async () => {
    const { site, listing, catalogue, advance } = await provider();
    const before = await catalogue.read();
    expect(before.models.map((model) => model.id)).toContain("gpt-6.1-terra");
    expect(before.default).toBe("gpt-6.1-terra");

    // OpenAI ships GPT-6.2 Terra and retires GPT-6.1 Terra.
    site.set(LISTING, {
      ...listing,
      data: [
        ...listing.data.filter(
          (model: { id: string }) => model.id !== "gpt-6.1-terra",
        ),
        {
          id: "gpt-6.2-terra",
          object: "model",
          created: 1_793_000_000,
          owned_by: "system",
        },
      ],
    });
    const models = await fixture("models-dev-api.json");
    models.openai.models["gpt-6.2-terra"] = {
      ...models.openai.models["gpt-6.1-terra"],
      id: "gpt-6.2-terra",
      name: "GPT-6.2 Terra",
      release_date: "2026-11-04",
    };
    site.set(MODELS_DEV, models);

    // Not before the schedule.
    advance(REFRESH_MS / 2);
    expect((await catalogue.read()).default).toBe("gpt-6.1-terra");
    // The schedule's refresh, through the same path the timer takes.
    advance(REFRESH_MS);
    await catalogue.refresh();

    const after = await catalogue.read();
    const ids = after.models.map((model) => model.id);
    expect(ids).toContain("gpt-6.2-terra");
    expect(ids).not.toContain("gpt-6.1-terra");
    expect(after.default).toBe("gpt-6.2-terra");
    expect(efforts(after, "gpt-6.2-terra")?.efforts).toEqual([
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    // A conversation still on the retired model now runs on the default.
    expect(
      await catalogue.choose({ model: "gpt-6.1-terra", effort: "max" }),
    ).toEqual({
      model: "gpt-6.2-terra",
      label: "GPT-6.2 Terra",
      effort: "max",
      listed: true,
    });
  });

  test("a model past the shutdown date OpenAI lists drops out on its own", async () => {
    const { site, listing, catalogue } = await provider();
    site.set(LISTING, {
      ...listing,
      data: listing.data.map((model: { id: string }) =>
        model.id === "gpt-6-luna"
          ? { ...model, shutdown_date: "2000-01-01" }
          : model,
      ),
    });
    expect(
      (await catalogue.read()).models.map((model) => model.id),
    ).not.toContain("gpt-6-luna");
  });

  test("a refresh that fails keeps the last good list", async () => {
    const { site, catalogue, advance } = await provider();
    await catalogue.read();
    site.set(LISTING, new Response("down", { status: 503 }));
    advance(REFRESH_MS + 1);
    await catalogue.refresh();
    const read = await catalogue.read();
    expect(read.choosable).toBe(true);
    expect(read.default).toBe("gpt-6.1-terra");
  });

  test("a provider refusing a model refreshes at once, at most once a minute", async () => {
    const { site, listing, catalogue, advance } = await provider();
    await catalogue.read();
    expect(site.asked(LISTING)).toBe(1);
    site.set(LISTING, {
      ...listing,
      data: listing.data.filter(
        (model: { id: string }) => model.id !== "gpt-6.1-sol",
      ),
    });

    expect(
      isModelUnavailableMessage(
        "Error code: 400 - {'detail': \"The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.\"}",
      ),
    ).toBe(true);
    expect(
      isModelUnavailableMessage(
        "The model `gpt-6.1-sol` does not exist or you do not have access to it.",
      ),
    ).toBe(true);
    expect(isModelUnavailableMessage("Rate limit reached")).toBe(false);

    reportModelRejected();
    reportModelRejected();
    await catalogue.refresh();
    expect(site.asked(LISTING)).toBe(2);
    expect(
      (await catalogue.read()).models.map((model) => model.id),
    ).not.toContain("gpt-6.1-sol");

    advance(61_000);
    reportModelRejected();
    await catalogue.refresh();
    expect(site.asked(LISTING)).toBeGreaterThanOrEqual(3);
  });

  test("a stale list is refreshed in the background while it keeps answering", async () => {
    const { site, catalogue, advance } = await provider();
    await catalogue.read();
    advance(REFRESH_MS + 1);
    const read = await catalogue.read();
    // Answered at once from what it had.
    expect(read.default).toBe("gpt-6.1-terra");
    await catalogue.refresh();
    expect(site.asked(LISTING)).toBe(2);
  });
});

describe("the catalogue a deployment offers", () => {
  test("lists the provider's chat models, newest first, with the deployment's model as the default", async () => {
    const { fetcher, calls } = provider(
      openAIListing([
        "gpt-4o",
        "text-embedding-3-small",
        "gpt-5.5",
        "gpt-6-sol",
      ]),
    );
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
    });

    expect(await catalogue.read()).toEqual({
      provider: "openai",
      source: "openai",
      exposure: "all",
      default: "gpt-5.5",
      choosable: true,
      models: [
        {
          id: "gpt-6-sol",
          label: "GPT-6 Sol",
          provider: "openai",
          providerLabel: "OpenAI",
          vendor: "openai",
        },
        {
          id: "gpt-5.5",
          label: "GPT-5.5",
          provider: "openai",
          providerLabel: "OpenAI",
          vendor: "openai",
        },
        {
          id: "gpt-4o",
          label: "GPT-4o",
          provider: "openai",
          providerLabel: "OpenAI",
          vendor: "openai",
        },
      ],
    });
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/models");
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  test("asks the provider once and answers from memory after that", async () => {
    const { fetcher, calls } = provider(openAIListing(["gpt-5.5", "gpt-4o"]));
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
    });
    await Promise.all([catalogue.read(), catalogue.read()]);
    await catalogue.read();
    expect(calls).toHaveLength(1);
  });

  test("asks again once what it read has gone stale, without making anybody wait", async () => {
    const { fetcher, calls } = provider(openAIListing(["gpt-5.5", "gpt-4o"]));
    let clock = 0;
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      now: () => clock,
      refreshMs: 1_000_000,
    });
    await catalogue.read();
    clock = 1_000_001;
    await catalogue.read();
    await catalogue.refresh();
    expect(calls).toHaveLength(2);
  });

  test("Anthropic is asked with its own headers and its display names are kept", async () => {
    const { fetcher, calls } = provider({
      data: [
        {
          id: "claude-haiku-5-5",
          display_name: "Claude Haiku 5.5",
          created_at: "2026-05-01T00:00:00Z",
        },
        {
          id: "claude-opus-5-5",
          display_name: "Claude Opus 5.5",
          created_at: "2026-06-01T00:00:00Z",
        },
        {
          id: "claude-sonnet-5-5",
          display_name: "Claude Sonnet 5.5",
          created_at: "2026-05-15T00:00:00Z",
        },
      ],
    });
    const catalogue = createModelCatalogue({
      model: { provider: "anthropic", defaultModel: "claude-sonnet-5-5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
    });

    expect((await catalogue.read()).models).toEqual([
      {
        id: "claude-opus-5-5",
        label: "Claude Opus 5.5",
        provider: "anthropic",
        providerLabel: "Anthropic",
        vendor: "anthropic",
      },
      {
        id: "claude-sonnet-5-5",
        label: "Claude Sonnet 5.5",
        provider: "anthropic",
        providerLabel: "Anthropic",
        vendor: "anthropic",
      },
      {
        id: "claude-haiku-5-5",
        label: "Claude Haiku 5.5",
        provider: "anthropic",
        providerLabel: "Anthropic",
        vendor: "anthropic",
      },
    ]);
    expect(calls[0]?.headers["x-api-key"]).toBe(KEY);
    expect(calls[0]?.headers["anthropic-version"]).toBe("2023-06-01");
  });

  test("a gateway that needs no key is asked without one", async () => {
    const { fetcher, calls } = provider(openAIListing(["fast", "smart"]));
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "fast" },
      apiKey: async () => null,
      environment: { OPENAI_BASE_URL: "http://127.0.0.1:4011/v1" },
      fetch: fetcher,
      capabilitiesUrl: null,
    });
    expect((await catalogue.read()).models.map((model) => model.id)).toEqual([
      "smart",
      "fast",
    ]);
    expect(calls[0]?.headers).toEqual({});
  });

  test("a configured model the provider no longer lists is never the default", async () => {
    // The ChatGPT plan's gpt-5.5 was this: configured, not offered, and every message failed.
    const { fetcher } = provider(openAIListing(["gpt-4o", "gpt-6-sol"]));
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
    });
    const read = await catalogue.read();
    expect(read.models.map((model) => model.id)).toEqual([
      "gpt-6-sol",
      "gpt-4o",
    ]);
    expect(read.default).toBe("gpt-6-sol");
  });

  test("a gateway's configured model is offered even when its listing leaves it out", async () => {
    // A gateway's operator named that model on purpose; its listing may be partial.
    const { fetcher } = provider(openAIListing(["fast"]));
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "smart" },
      apiKey: async () => null,
      environment: { OPENAI_BASE_URL: "http://127.0.0.1:4011/v1" },
      fetch: fetcher,
      capabilitiesUrl: null,
    });
    const read = await catalogue.read();
    expect(read.models.map((model) => model.id)).toEqual(["smart", "fast"]);
    expect(read.default).toBe("smart");
  });

  test("a read while the first listing is still on its way waits for it, rather than answering empty", async () => {
    // A router's list and models.dev take seconds; the picker can open in that window after boot.
    let release: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetcher = (async (url: string | URL | Request) => {
      if (String(url) === "https://models.dev/api.json")
        return new Response("unavailable", { status: 503 });
      await arrived;
      return Response.json(openAIListing(["fast", "smart"]));
    }) as typeof fetch;
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "smart" },
      apiKey: async () => null,
      environment: { OPENAI_BASE_URL: "http://127.0.0.1:4011/v1" },
      fetch: fetcher,
      log: () => undefined,
    });
    const stop = catalogue.start();
    try {
      const reading = catalogue.read();
      release();
      const read = await reading;
      expect(read.choosable).toBe(true);
      expect(read.models.map((model) => model.id)).toEqual(["smart", "fast"]);
    } finally {
      stop();
    }
  });

  test("a gateway routing every vendor keeps the model its operator named, not one vendor's middle", async () => {
    // A router such as OpenRouter lists every vendor's models under their namespaced names, and
    // models.dev knows each one's line and price, so a middle could be computed across all of them.
    // Listed together, as a router does: one release date, so only the line and the price differ.
    const listing = {
      object: "list",
      data: [
        "openai/gpt-6-luna",
        "openai/gpt-6.1-terra",
        "openai/gpt-6.1-sol",
        "anthropic/claude-sonnet-5-5",
        "x-ai/grok-4.7",
      ].map((id) => ({ id, object: "model", created: 1_790_000_000 })),
    };
    const modelsDev = await Bun.file(
      `${import.meta.dir}/fixtures/model-listings/models-dev-api.json`,
    ).json();
    const fetcher = (async (url: string | URL | Request) =>
      Response.json(
        String(url) === "https://models.dev/api.json" ? modelsDev : listing,
      )) as typeof fetch;
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "x-ai/grok-4.7" },
      apiKey: async () => null,
      environment: { OPENAI_BASE_URL: "https://openrouter.ai/api/v1" },
      fetch: fetcher,
    });
    const read = await catalogue.read();
    expect(read.source).toBe("gateway");
    expect(read.default).toBe("x-ai/grok-4.7");
    // Under the names the gateway gives them, every one alike, with its maker's mark.
    expect(
      read.models.find((model) => model.id === "x-ai/grok-4.7"),
    ).toMatchObject({ label: "x-ai/grok-4.7", vendor: "xai" });
    // Each still says how it thinks, read from models.dev by its vendor's name.
    expect(
      read.models.find((model) => model.id === "anthropic/claude-sonnet-5-5")
        ?.efforts,
    ).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });

  test("a provider that cannot be read leaves only the deployment's model, and nothing to choose", async () => {
    const { fetcher } = provider({ error: "nope" }, 500);
    const logged: string[] = [];
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      log: (line) => logged.push(line),
    });
    expect(await catalogue.read()).toEqual({
      provider: "openai",
      source: "openai",
      exposure: "all",
      default: "gpt-5.5",
      choosable: false,
      models: [
        {
          id: "gpt-5.5",
          label: "GPT-5.5",
          provider: "openai",
          providerLabel: "OpenAI",
          vendor: "openai",
        },
      ],
    });
    expect(logged.join("\n")).toContain("model-list-unreadable");
    // Never the key.
    expect(logged.join("\n")).not.toContain(KEY);
  });

  test("an admin's allowlist narrows what is offered, and is read every time", async () => {
    const { fetcher } = provider(
      openAIListing(["gpt-4o", "gpt-5.5", "gpt-6-sol"]),
    );
    let allowlist = {
      enabled: true,
      models: ["openai/gpt-5.5", "openai/gpt-4o"],
    };
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      allowlist: () => allowlist,
    });
    expect((await catalogue.read()).models.map((model) => model.id)).toEqual([
      "gpt-5.5",
      "gpt-4o",
    ]);
    // An admin taking every model away leaves the default, and nothing to pick.
    allowlist = { enabled: true, models: [] };
    const read = await catalogue.read();
    expect(read.models.map((model) => model.id)).toEqual(["gpt-5.5"]);
    expect(read.choosable).toBe(false);
    expect(read.exposure).toBe("allowed");
  });

  test("a team whose admin enforces no allowlist picks from everything listed", async () => {
    const { fetcher } = provider(
      openAIListing(["gpt-4o", "gpt-5.5", "gpt-6-sol"]),
    );
    // The setting's default: off, nothing allowed yet. It once left every team on the default alone.
    let allowlist = { enabled: false, models: [] as string[] };
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      allowlist: () => allowlist,
    });
    const off = await catalogue.read();
    expect(off.models.map((model) => model.id)).toEqual([
      "gpt-6-sol",
      "gpt-5.5",
      "gpt-4o",
    ]);
    expect(off.choosable).toBe(true);
    expect(off.exposure).toBe("all");
    expect(await catalogue.allows("gpt-4o")).toBe(true);
    // The admin's page still shows the allowlist's controls for a team.
    expect((await catalogue.available()).exposure).toBe("allowed");

    // Turned on, it narrows at once: the default and what is allowed.
    allowlist = { enabled: true, models: ["openai/gpt-4o"] };
    const on = await catalogue.read();
    expect(on.models.map((model) => model.id)).toEqual(["gpt-5.5", "gpt-4o"]);
    expect(on.exposure).toBe("allowed");
    expect(await catalogue.allows("gpt-6-sol")).toBe(false);
  });

  test("a team gets the default only until an admin allows a model, and then picks among those", async () => {
    const { fetcher } = provider(
      openAIListing(["gpt-4o", "gpt-5.5", "gpt-6-sol"]),
    );
    let allowed: string[] = [];
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      allowlist: () => ({ enabled: true, models: allowed }),
    });
    const before = await catalogue.read();
    expect(before.exposure).toBe("allowed");
    expect(before.models.map((model) => model.id)).toEqual(["gpt-5.5"]);
    expect(before.choosable).toBe(false);

    allowed = ["openai/gpt-6-sol"];
    const after = await catalogue.read();
    expect(after.models.map((model) => model.id)).toEqual([
      "gpt-6-sol",
      "gpt-5.5",
    ]);
    expect(after.choosable).toBe(true);
  });

  test("one person on their own machine is offered everything, and no allowlist narrows it", async () => {
    const { fetcher } = provider(
      openAIListing(["gpt-4o", "gpt-5.5", "gpt-6-sol"]),
    );
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
    });
    const read = await catalogue.read();
    expect(read.exposure).toBe("all");
    expect(read.models.map((model) => model.id)).toEqual([
      "gpt-6-sol",
      "gpt-5.5",
      "gpt-4o",
    ]);
    expect(read.choosable).toBe(true);
  });

  test("an allowed model the provider stops listing drops out, and a pick on it runs on the default", async () => {
    const listing = openAIListing(["gpt-4o", "gpt-5.5", "gpt-6-sol"]);
    const { fetcher } = provider(listing);
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      allowlist: () => ({ enabled: true, models: ["openai/gpt-6-sol"] }),
    });
    expect(await catalogue.choose({ model: "gpt-6-sol" })).toEqual({
      model: "gpt-6-sol",
      label: "GPT-6 Sol",
      listed: true,
    });
    listing.data = listing.data.filter((model) => model.id !== "gpt-6-sol");
    await catalogue.refresh();
    expect((await catalogue.read()).models.map((model) => model.id)).toEqual([
      "gpt-5.5",
    ]);
    expect(await catalogue.choose({ model: "gpt-6-sol" })).toEqual({
      model: "gpt-5.5",
      label: "GPT-5.5",
      listed: true,
    });
  });

  test("allows only what it offers", async () => {
    const { fetcher } = provider(openAIListing(["gpt-4o", "gpt-5.5"]));
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      allowlist: () => ({ enabled: true, models: ["openai/gpt-5.5"] }),
    });
    expect(await catalogue.allows("gpt-5.5")).toBe(true);
    expect(await catalogue.allows("gpt-4o")).toBe(false);
    expect(await catalogue.allows("text-embedding-3-small")).toBe(false);
    expect(await catalogue.allows("anthropic/claude-opus-5-5")).toBe(false);
  });

  test("an admin sees every model the listing offers, whatever the allowlist says", async () => {
    const { fetcher } = provider(
      openAIListing(["gpt-4o", "gpt-5.5", "gpt-6-sol"]),
    );
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      allowlist: () => ({ enabled: true, models: ["openai/gpt-5.5"] }),
    });
    expect(await catalogue.available()).toEqual({
      provider: "openai",
      source: "openai",
      exposure: "allowed",
      default: "gpt-5.5",
      listed: true,
      models: [
        {
          id: "gpt-6-sol",
          label: "GPT-6 Sol",
          provider: "openai",
          providerLabel: "OpenAI",
          vendor: "openai",
        },
        {
          id: "gpt-5.5",
          label: "GPT-5.5",
          provider: "openai",
          providerLabel: "OpenAI",
          vendor: "openai",
        },
        {
          id: "gpt-4o",
          label: "GPT-4o",
          provider: "openai",
          providerLabel: "OpenAI",
          vendor: "openai",
        },
      ],
    });
  });

  test("an unreadable listing leaves an admin only the deployment's model", async () => {
    const { fetcher } = provider({ error: "down" }, 503);
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5.5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      log: () => undefined,
    });
    expect(await catalogue.available()).toEqual({
      provider: "openai",
      source: "openai",
      exposure: "all",
      default: "gpt-5.5",
      listed: false,
      models: [
        {
          id: "gpt-5.5",
          label: "GPT-5.5",
          provider: "openai",
          providerLabel: "OpenAI",
          vendor: "openai",
        },
      ],
    });
  });
});

describe("GET /api/models/available", () => {
  const catalogue = createModelCatalogue({
    model: { provider: "openai", defaultModel: "gpt-5.5" },
    apiKey: async () => KEY,
    environment: {},
    fetch: provider(openAIListing(["gpt-4o", "gpt-5.5"])).fetcher,
    capabilitiesUrl: null,
    allowlist: () => ({ enabled: true, models: ["openai/gpt-5.5"] }),
  });
  const as =
    (role: "admin" | "user"): MiddlewareHandler<{ Variables: AppVariables }> =>
    async (context, next) => {
      context.set("actor", { id: "someone", role } as AppVariables["actor"]);
      await next();
    };

  test("answers an admin with the whole listing", async () => {
    const response = await createModelRoutes(catalogue, as("admin")).request(
      "/available",
    );
    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as { models: { id: string }[] }).models.map(
        (model) => model.id,
      ),
    ).toEqual(["gpt-5.5", "gpt-4o"]);
  });

  test("refuses anybody else", async () => {
    const response = await createModelRoutes(catalogue, as("user")).request(
      "/available",
    );
    expect(response.status).toBe(403);
  });
});

describe("multi-provider catalogue across all connected providers", () => {
  test("lists models from Anthropic, Google OAuth, OpenAI, and OpenCode with canonical provider metadata and qualified secondary IDs", async () => {
    const { fetcher } = web({
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000": {
        models: [
          {
            name: "models/gemini-2.5-pro",
            displayName: "Gemini 2.5 Pro",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
            supportedGenerationMethods: ["generateContent"],
          },
        ],
      },
      "https://api.anthropic.com/v1/models?limit=1000": {
        data: [
          {
            id: "claude-sonnet-4-5",
            display_name: "Claude Sonnet 4.5",
            created_at: "2026-09-01T00:00:00Z",
            capabilities: {
              effort: {
                low: { supported: true },
                medium: { supported: true },
                high: { supported: true },
              },
            },
          },
          {
            id: "claude-opus-4-5",
            display_name: "Claude Opus 4.5",
            created_at: "2026-08-15T00:00:00Z",
          },
        ],
      },
      "https://api.openai.com/v1/models": openAIListing(["gpt-5", "gpt-4.1"]),
      "https://opencode.ai/zen/v1/models": openAIListing([
        "claude-sonnet-4-5",
        "big-pickle",
      ]),
    });

    const catalogue = createModelCatalogue({
      model: { provider: "google", defaultModel: "gemini-2.5-flash" },
      apiKey: async () => null,
      webOAuthToken: async (p) =>
        p === "google"
          ? { accessToken: "ya29.google-oauth", quotaProject: "gcp-1" }
          : null,
      listVaultCredentials: async () => [
        {
          id: "cred-anthropic",
          kind: "model",
          provider: "anthropic",
          keyId: "anthropic-api-key",
          metadata: {},
          revokedAt: null,
        },
      ],
      providerApiKey: async (p) =>
        p === "anthropic" ? "sk-ant-api03-vault" : null,
      environment: {
        OPENAI_API_KEY: "sk-openai-env",
        OPENCODE_API_KEY: "oc-env-key",
      },
      fetch: fetcher,
      capabilitiesUrl: null,
      log: () => undefined,
    });

    const read = await catalogue.read();
    expect(read.choosable).toBe(true);
    expect(read.provider).toBe("google");

    // Primary provider models come first (unqualified), followed by Anthropic, OpenAI, and OpenCode.
    const providersInOrder = Array.from(
      new Set(read.models.map((m) => m.provider)),
    );
    expect(providersInOrder).toEqual([
      "google",
      "anthropic",
      "openai",
      "opencode",
    ]);

    expect(
      read.models.find((m) => m.id === "anthropic/claude-sonnet-4-5"),
    ).toEqual({
      id: "anthropic/claude-sonnet-4-5",
      label: "Claude Sonnet 4.5",
      provider: "anthropic",
      providerLabel: "Anthropic",
      vendor: "anthropic",
      efforts: ["low", "medium", "high"],
    });
    expect(read.models.find((m) => m.id === "openai/gpt-5")).toMatchObject({
      id: "openai/gpt-5",
      label: "GPT-5",
      provider: "openai",
      providerLabel: "OpenAI",
      vendor: "openai",
    });
    expect(
      read.models.find((m) => m.id === "opencode/claude-sonnet-4-5"),
    ).toMatchObject({
      id: "opencode/claude-sonnet-4-5",
      provider: "opencode",
      providerLabel: "OpenCode",
    });

    // Selecting a non-default provider's model resolves with its canonical provider & qualified ID.
    expect(await catalogue.allows("anthropic/claude-sonnet-4-5")).toBe(true);
    expect(
      await catalogue.choose({
        model: "anthropic/claude-sonnet-4-5",
        effort: "high",
      }),
    ).toEqual({
      model: "anthropic/claude-sonnet-4-5",
      provider: "anthropic",
      label: "Claude Sonnet 4.5",
      effort: "high",
      listed: true,
    });
  });

  test("falls back cleanly to pi-ai's built-in catalog on transient 5xx while treating 401 as disconnected", async () => {
    const { fetcher, set } = web({
      "https://api.openai.com/v1/models": openAIListing(["gpt-5", "gpt-4.1"]),
      "https://api.anthropic.com/v1/models?limit=1000": new Response(
        "upstream error",
        { status: 503 },
      ),
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000":
        new Response("unauthorized", { status: 401 }),
    });

    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5" },
      apiKey: async () => "sk-openai-primary",
      webOAuthToken: async (p) =>
        p === "google" ? { accessToken: "ya29.revoked-google-oauth" } : null,
      environment: {
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-claude-env",
      },
      fetch: fetcher,
      capabilitiesUrl: null,
      log: () => undefined,
    });

    const read = await catalogue.read();
    const anthropicModels = read.models.filter(
      (m) => m.provider === "anthropic",
    );
    const googleModels = read.models.filter((m) => m.provider === "google");
    const openaiModels = read.models.filter((m) => m.provider === "openai");

    expect(openaiModels.length).toBeGreaterThan(0);
    // 503 transient failure falls back to pi-ai built-in catalog.
    expect(anthropicModels.length).toBeGreaterThan(0);
    expect(anthropicModels.every((m) => m.id.startsWith("anthropic/"))).toBe(
      true,
    );
    expect(anthropicModels[0]?.providerLabel).toBe("Anthropic");
    // M5: 401 auth failure treats Google OAuth as disconnected (no stale/static models shown).
    expect(googleModels).toEqual([]);

    // Once Anthropic answers live, a subsequent 503 preserves the last good live list.
    set("https://api.anthropic.com/v1/models?limit=1000", {
      data: [
        {
          id: "claude-sonnet-9-fresh",
          display_name: "Claude Sonnet 9 Fresh",
          created_at: "2026-11-01T00:00:00Z",
        },
      ],
    });
    await catalogue.refresh();
    expect(
      (await catalogue.read()).models.some(
        (m) => m.id === "anthropic/claude-sonnet-9-fresh",
      ),
    ).toBe(true);

    set(
      "https://api.anthropic.com/v1/models?limit=1000",
      new Response("down", { status: 503 }),
    );
    await catalogue.refresh();
    expect(
      (await catalogue.read()).models.some(
        (m) => m.id === "anthropic/claude-sonnet-9-fresh",
      ),
    ).toBe(true);

    // A 401 drops the cached list immediately.
    set(
      "https://api.anthropic.com/v1/models?limit=1000",
      new Response("revoked", { status: 401 }),
    );
    await catalogue.refresh();
    expect(
      (await catalogue.read()).models.filter((m) => m.provider === "anthropic"),
    ).toEqual([]);
  });

  test("surfaces Google Gemini models from pi-ai catalog when Google OAuth live /v1beta/models returns 403 (secondary provider) and logs sanitized reason", async () => {
    const logged: string[] = [];
    const leakedToken = "ya29.a0AfB_secret_token_never_log_1234567890";
    const { fetcher } = web({
      "https://api.openai.com/v1/models": openAIListing(["gpt-5", "gpt-4.1"]),
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000":
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              status: "PERMISSION_DENIED",
              message: `Generative Language API has not been used in project 12345 before or it is disabled (token ${leakedToken}).`,
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                  reason: "SERVICE_DISABLED",
                  domain: "googleapis.com",
                },
              ],
            },
          }),
          {
            status: 403,
            headers: { "content-type": "application/json" },
          },
        ),
    });

    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5" },
      apiKey: async () => "sk-openai-primary",
      webOAuthToken: async (p) =>
        p === "google" ? { accessToken: leakedToken } : null,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      log: (line) => {
        logged.push(line);
      },
    });

    const read = await catalogue.read();
    const googleModels = read.models.filter((m) => m.provider === "google");
    expect(googleModels.length).toBeGreaterThan(0);
    expect(googleModels.some((m) => m.id === "google/gemini-2.5-pro")).toBe(
      true,
    );
    expect(googleModels.some((m) => m.id === "google/gemini-2.5-flash")).toBe(
      true,
    );
    expect(googleModels.every((m) => m.providerLabel === "Google Gemini")).toBe(
      true,
    );
    expect(await catalogue.allows("google/gemini-2.5-pro")).toBe(true);

    const parsedLogs = logged.map((line) => JSON.parse(line));
    const googleLog = parsedLogs.find(
      (entry) =>
        entry.type === "model-list-unreadable" && entry.source === "google",
    );
    expect(googleLog).toMatchObject({
      type: "model-list-unreadable",
      source: "google",
      status: 403,
      reason: "SERVICE_DISABLED",
    });
    expect(String(googleLog.detail)).toContain(
      "Generative Language API has not been used",
    );
    expect(logged.join("\n")).not.toContain(leakedToken);
  });

  test("surfaces Google Gemini models from pi-ai catalog when Google OAuth is primary and live /v1beta/models returns 403", async () => {
    const logged: string[] = [];
    const { fetcher } = web({
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000":
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              status: "PERMISSION_DENIED",
              message: "Request had insufficient authentication scopes.",
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                  reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
                },
              ],
            },
          }),
          {
            status: 403,
            headers: { "content-type": "application/json" },
          },
        ),
    });

    const catalogue = createModelCatalogue({
      model: { provider: "google", defaultModel: "gemini-2.5-flash" },
      apiKey: async () => null,
      webOAuthToken: async (p) =>
        p === "google" ? { accessToken: "ya29.google-primary-403" } : null,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      log: (line) => {
        logged.push(line);
      },
    });

    const read = await catalogue.read();
    expect(read.choosable).toBe(true);
    expect(read.models.some((m) => m.id === "gemini-2.5-pro")).toBe(true);
    expect(read.models.some((m) => m.id === "gemini-2.5-flash")).toBe(true);

    const parsedLogs = logged.map((line) => JSON.parse(line));
    expect(
      parsedLogs.find((entry) => entry.type === "model-list-unreadable"),
    ).toMatchObject({
      type: "model-list-unreadable",
      source: "google",
      status: 403,
      reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT",
    });
  });

  test("B4: does not send OPENAI_API_KEY to api.openai.com when OPENAI_BASE_URL points to a non-OpenAI host", async () => {
    const { fetcher, calls } = web({
      "https://api.x.ai/v1/language-models": await fixture(
        "xai-language-models.json",
      ),
      "https://api.openai.com/v1/models": openAIListing(["gpt-5"]),
    });

    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "grok-4.7" },
      apiKey: async () => "xai-key-in-openai-slot",
      environment: {
        OPENAI_BASE_URL: "https://api.x.ai/v1",
        OPENAI_API_KEY: "xai-key-in-openai-slot",
      },
      fetch: fetcher,
      capabilitiesUrl: null,
      log: () => undefined,
    });

    const read = await catalogue.read();
    expect(calls.some((c) => c.url.includes("api.openai.com"))).toBe(false);
    expect(read.models.every((m) => m.provider === "xai")).toBe(true);
  });

  test("M1 & M2: OpenRouter models (including openrouter/auto and openrouter/free) never collide with direct OpenAI or lose their native prefix", async () => {
    const { fetcher } = web({
      "https://openrouter.ai/api/v1/models": openAIListing([
        "openrouter/auto",
        "openrouter/free",
        "openai/gpt-5",
      ]),
      "https://api.openai.com/v1/models": openAIListing(["gpt-5", "gpt-4.1"]),
    });

    const catalogue = createModelCatalogue({
      model: { provider: "openrouter", defaultModel: "openai/gpt-5" },
      apiKey: async () => "sk-or-test",
      environment: { OPENAI_API_KEY: "sk-openai-direct" },
      fetch: fetcher,
      capabilitiesUrl: null,
      log: () => undefined,
    });

    const read = await catalogue.read();
    const ids = read.models.map((m) => m.id);
    // Both OpenRouter's openai/gpt-5 and direct OpenAI's gpt-5 coexist without collision.
    expect(ids).toContain("openrouter/openai/gpt-5");
    expect(ids).toContain("openai/gpt-5");
    expect(ids).toContain("openrouter/openrouter/auto");
    expect(ids).toContain("openrouter/openrouter/free");

    // Selecting openrouter/auto or openrouter/free keeps the native `openrouter/` prefix intact.
    const autoChoice = await catalogue.choose({
      model: "openrouter/openrouter/auto",
    });
    expect(autoChoice.model).toBe("openrouter/openrouter/auto");
    expect(
      resolveModelForRun(
        { provider: "openrouter", defaultModel: "openai/gpt-5" },
        { model: autoChoice.model, provider: "openrouter" },
      ),
    ).toMatchObject({
      provider: "openrouter",
      defaultModel: "openrouter/auto",
    });

    expect(
      resolveModelForRun(
        { provider: "openai", defaultModel: "gpt-5" },
        { model: "openrouter/openrouter/free", provider: "openrouter" },
      ),
    ).toMatchObject({
      provider: "openrouter",
      defaultModel: "openrouter/free",
    });
  });

  test("B3: canonicalModelId and builtInModelFor never double-prefix cross-provider picks", async () => {
    expect(canonicalModelId({ model: "gpt-5" }, "openai")).toBe("openai/gpt-5");
    expect(
      canonicalModelId(
        { model: "anthropic/claude-sonnet-4-5", provider: "anthropic" },
        "openai",
      ),
    ).toBe("anthropic/claude-sonnet-4-5");
    expect(
      canonicalModelId(
        { model: "openrouter/auto", provider: "openrouter" },
        "openai",
      ),
    ).toBe("openrouter/openrouter/auto");

    expect(
      await builtInModelFor(
        {
          builtInModel: "openai/gpt-5",
          pickedModel: async () => "anthropic/claude-sonnet-4-5",
        },
        "actor-1",
        "thread-1",
      ),
    ).toBe("anthropic/claude-sonnet-4-5");
    expect(
      await builtInModelFor(
        {
          builtInModel: "openai/gpt-5",
          pickedModel: async () => "gpt-4.1",
        },
        "actor-1",
        "thread-1",
      ),
    ).toBe("openai/gpt-4.1");
  });

  test("B1, B2 & M6: POST /api/chat rejects disallowed modelOverride/effort and agent-resolver validates via chooseModel", async () => {
    const { fetcher } = web({
      "https://api.openai.com/v1/models": openAIListing(["gpt-5", "gpt-4.1"]),
      "https://api.anthropic.com/v1/models?limit=1000": {
        data: [
          {
            id: "claude-sonnet-4-5",
            display_name: "Claude Sonnet 4.5",
            capabilities: {
              effort: {
                low: { supported: true },
                high: { supported: true },
                max: { supported: true },
              },
            },
          },
        ],
      },
    });
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5" },
      apiKey: async () => "sk-openai",
      environment: { ANTHROPIC_API_KEY: "sk-ant" },
      allowlist: () => ({
        enabled: true,
        models: ["openai/gpt-5", "anthropic/claude-sonnet-4-5"],
      }),
      fetch: fetcher,
      capabilitiesUrl: null,
      log: () => undefined,
    });

    const chatApp = createChatRoutes({
      requireUser: async (c, next) => {
        c.set("actor", { id: "u-1", role: "user" } as AppVariables["actor"]);
        await next();
      },
      store: {
        resolveThreadAccess: async () => ({
          channelId: "ch-1",
          agentIds: ["bot-1"],
        }),
      } as unknown as Parameters<typeof createChatRoutes>[0]["store"],
      streamBus: {} as Parameters<typeof createChatRoutes>[0]["streamBus"],
      runner: {} as Parameters<typeof createChatRoutes>[0]["runner"],
      workerId: "w-1",
      modelCatalogue: catalogue,
    });

    // Disallowed modelOverride is rejected with 400 before starting a run.
    const rejectedModel = await chatApp.request("/thread-1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({
        message: { content: "hi" },
        modelOverride: "openai/gpt-4.1",
      }),
    });
    expect(rejectedModel.status).toBe(400);

    // Unsupported effort on an allowed modelOverride is rejected with 400.
    const rejectedEffort = await chatApp.request("/thread-1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [CHAT_CSRF_HEADER]: CHAT_CSRF_VALUE,
      },
      body: JSON.stringify({
        message: { content: "hi" },
        modelOverride: "anthropic/claude-sonnet-4-5",
        effort: "minimal",
      }),
    });
    expect(rejectedEffort.status).toBe(400);

    // Agent resolver routes modelOverride + effortOverride through chooseModel so disallowed
    // overrides fall back cleanly and allowed cross-provider overrides resolve provider + effort.
    const seenChoices: Array<{
      model?: string | null;
      effort?: string | null;
    }> = [];
    const resolver = createActorAgentResolver({
      loadAgents: async () => [
        {
          id: "bot-1",
          name: "Helper",
          type: "built_in",
          systemPrompt: "Be helpful.",
        },
      ],
      model: { provider: "openai", defaultModel: "gpt-5" },
      resolveModelApiKey: async () => "sk-openai",
      resolveProviderApiKey: async (p) =>
        p === "anthropic" ? "sk-ant-vault" : "sk-openai",
      chooseModel: async (saved) => {
        seenChoices.push({ model: saved?.model, effort: saved?.effort });
        return catalogue.choose(saved);
      },
    });
    await resolver.resolveAgentForActor(
      { id: "u-1", role: "user" } as Parameters<
        typeof resolver.resolveAgentForActor
      >[0],
      "bot-1",
      {
        modelOverride: "anthropic/claude-sonnet-4-5",
        effortOverride: "max",
      },
    );
    expect(seenChoices).toEqual([
      { model: "anthropic/claude-sonnet-4-5", effort: "max" },
    ]);
  });

  test("M5: failed primary refresh does not advance snapshot.at so retries still occur after RETRY_MS", async () => {
    let clock = 1_000_000_000_000;
    const { fetcher, set, asked } = web({
      "https://api.openai.com/v1/models": openAIListing(["gpt-5", "gpt-4.1"]),
    });
    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5" },
      apiKey: async () => KEY,
      environment: {},
      fetch: fetcher,
      capabilitiesUrl: null,
      now: () => clock,
      log: () => undefined,
    });

    await catalogue.read();
    expect(asked("https://api.openai.com/v1/models")).toBe(1);

    // Primary fails at refresh time; snapshot.at must NOT advance so 5-min retry still works.
    set(
      "https://api.openai.com/v1/models",
      new Response("down", { status: 503 }),
    );
    clock += REFRESH_MS + 1;
    await catalogue.refresh();
    expect(asked("https://api.openai.com/v1/models")).toBe(2);

    // Advance only 6 minutes (>> 5-min RETRY_MS, << 6-hour REFRESH_MS): read() triggers background retry.
    set(
      "https://api.openai.com/v1/models",
      openAIListing(["gpt-6", "gpt-5", "gpt-4.1"]),
    );
    clock += 6 * 60_000;
    await catalogue.read();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(asked("https://api.openai.com/v1/models")).toBe(3);
  });

  test("selecting a non-default provider model routes through resolveModelForRun and buildAgents with that provider's own credential", async () => {
    const resolved = resolveModelForRun(
      { provider: "openai", defaultModel: "gpt-4.1" },
      { model: "anthropic/claude-sonnet-4-5", provider: "anthropic" },
    );
    expect(resolved.provider).toBe("anthropic");
    expect(resolved.defaultModel).toBe("claude-sonnet-4-5");

    const parsedOverride = resolveModelForRun(
      { provider: "anthropic", defaultModel: "claude-sonnet-4-5" },
      { model: "google/gemini-2.5-pro" },
      {},
    );
    expect(parsedOverride.provider).toBe("google");
    expect(parsedOverride.defaultModel).toBe("gemini-2.5-pro");

    // End-to-end buildAgents run: default provider is openai, picked model is google/gemini-2.5-flash (Web OAuth)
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
      const sse = `data: ${JSON.stringify({
        candidates: [
          {
            content: { role: "model", parts: [{ text: "hello from gemini" }] },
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
      const bot: RegisteredAgent = {
        id: "bot-cross",
        name: "CrossBot",
        type: "built_in",
        systemPrompt: "Be concise.",
      };
      const agents = await buildAgents(
        [bot],
        { provider: "openai", defaultModel: "gpt-4.1" },
        "sk-openai-must-not-leak",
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
        async () => ({
          model: "google/gemini-2.5-flash",
          provider: "google",
          label: "Gemini 2.5 Flash",
          listed: true,
        }),
        undefined,
        undefined,
        undefined,
        async (p) =>
          p === "google" ? { accessToken: "ya29.cross-provider-oauth" } : null,
        async () => null,
      );
      const runInput: RunAgentInput = {
        threadId: "t-cross",
        runId: "r-cross",
        messages: [{ id: "m-1", role: "user", content: "hi" }],
        tools: [],
        context: [],
        state: {},
        forwardedProps: {},
      };
      const events = await lastValueFrom(
        agents["bot-cross"]!.run(runInput).pipe(toArray()),
      );
      expect(events.some((e) => e.type === EventType.RUN_FINISHED)).toBe(true);
      expect(recorded[0]?.url).toContain("generativelanguage.googleapis.com");
      expect(recorded[0]?.headers.authorization).toBe(
        "Bearer ya29.cross-provider-oauth",
      );
      expect(JSON.stringify(recorded[0]?.headers)).not.toContain(
        "sk-openai-must-not-leak",
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("M4: Vault create files model keys under the provider's own vaultKeyId and create/revoke trigger catalogue refresh", async () => {
    const created: Array<{ provider: string; keyId: string }> = [];
    let refreshCount = 0;
    const args: never[] = Array.from({ length: 35 }) as never[];
    args[0] = loadConfig(testEnvironment()) as never;
    args[1] = {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          user: {
            id: "admin-1",
            email: "admin@example.com",
            name: "Admin",
            image: null,
          },
        }),
      },
    } as never;
    args[2] = { rolesForUser: async () => ["admin"] } as never;
    args[4] = {
      modelKey: { provider: "openai", keyId: "openai-api-key" },
      list: async () => [],
      create: async (input: {
        kind: "model";
        provider: string;
        keyId: string;
        metadata: Record<string, unknown>;
      }) => {
        created.push({ provider: input.provider, keyId: input.keyId });
        return {
          id: "cred-new",
          kind: input.kind,
          provider: input.provider,
          keyId: input.keyId,
          metadata: input.metadata,
          revokedAt: null,
        };
      },
      rotate: async (input: {
        kind: "model";
        provider: string;
        keyId: string;
        metadata: Record<string, unknown>;
      }) => ({
        id: "cred-rot",
        kind: input.kind,
        provider: input.provider,
        keyId: input.keyId,
        metadata: input.metadata,
        revokedAt: null,
      }),
      revoke: async (id: string) => ({ id, revokedAt: new Date() }),
    } as never;
    args[34] = {
      models: {
        source: "openai",
        read: async () => ({
          provider: "openai",
          source: "openai",
          exposure: "all",
          default: "gpt-5",
          models: [],
          choosable: false,
        }),
        available: async () => ({
          provider: "openai",
          source: "openai",
          exposure: "all",
          default: "gpt-5",
          models: [],
          listed: false,
        }),
        choose: async () => ({ model: "gpt-5", listed: false }),
        refresh: async () => {
          refreshCount += 1;
        },
        allows: async () => false,
        effortsFor: async () => [],
        start: () => () => {},
      },
    } as never;
    const app = createApp(...args);

    const createRes = await app.request("/api/admin/credentials", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "model",
        provider: "anthropic",
        plaintext: "sk-ant-api03-vault",
        metadata: {},
      }),
    });
    expect(createRes.status).toBe(201);
    expect(created).toEqual([
      { provider: "anthropic", keyId: "anthropic-api-key" },
    ]);
    expect(refreshCount).toBe(1);

    const revokeRes = await app.request(
      "/api/admin/credentials/cred-new/revoke",
      { method: "POST" },
    );
    expect(revokeRes.status).toBe(200);
    expect(refreshCount).toBe(2);
  });

  test("surfaces latest Dec 2026 Google Gemini models newest-first from models.dev fallback when live /v1beta/models returns 403, excluding non-chat models", async () => {
    const modelsDevGoogle = {
      google: {
        models: {
          "gemini-helium": {
            id: "gemini-helium",
            name: "Gemini Helium",
            family: "gemini",
            reasoning: true,
            reasoning_options: [
              {
                type: "effort",
                values: ["minimal", "low", "medium", "high", "xhigh"],
              },
            ],
            tool_call: true,
            release_date: "2026-12-18",
            modalities: { input: ["text", "image"], output: ["text"] },
            cost: { input: 1.5, output: 7.5 },
          },
          "gemini-4-neon": {
            id: "gemini-4-neon",
            name: "Gemini 4 Neon",
            family: "gemini",
            reasoning: true,
            reasoning_options: [
              { type: "effort", values: ["low", "medium", "high", "xhigh"] },
            ],
            tool_call: true,
            release_date: "2026-11-18",
            modalities: { input: ["text", "image"], output: ["text"] },
            cost: { input: 3, output: 15 },
          },
          "gemini-4-hydrogen": {
            id: "gemini-4-hydrogen",
            name: "Gemini 4 Hydrogen",
            family: "gemini",
            reasoning: true,
            reasoning_options: [
              { type: "effort", values: ["low", "medium", "high", "xhigh"] },
            ],
            tool_call: true,
            release_date: "2026-11-12",
            modalities: { input: ["text", "image"], output: ["text"] },
            cost: { input: 1.5, output: 7.5 },
          },
          "gemini-4-carbon": {
            id: "gemini-4-carbon",
            name: "Gemini 4 Carbon",
            family: "gemini",
            reasoning: true,
            reasoning_options: [
              { type: "effort", values: ["low", "medium", "high"] },
            ],
            tool_call: true,
            release_date: "2026-11-10",
            modalities: { input: ["text", "image"], output: ["text"] },
            cost: { input: 4, output: 20 },
          },
          "gemini-4-argon": {
            id: "gemini-4-argon",
            name: "Gemini 4 Argon",
            family: "gemini",
            reasoning: true,
            reasoning_options: [
              { type: "effort", values: ["low", "medium", "high"] },
            ],
            tool_call: true,
            release_date: "2026-10-13",
            modalities: { input: ["text", "image"], output: ["text"] },
            cost: { input: 4, output: 20 },
          },
          "gemini-3.8-flash": {
            id: "gemini-3.8-flash",
            name: "Gemini 3.8 Flash",
            family: "gemini-flash",
            reasoning: true,
            reasoning_options: [
              { type: "effort", values: ["low", "medium", "high"] },
            ],
            tool_call: true,
            release_date: "2026-09-02",
            modalities: { input: ["text", "image"], output: ["text"] },
            cost: { input: 1.5, output: 7.5 },
          },
          "gemini-embedding-2": {
            id: "gemini-embedding-2",
            type: "embedding",
            name: "Gemini Embedding 2",
            tool_call: false,
            release_date: "2026-04-22",
            modalities: { input: ["text"], output: ["text"] },
          },
          "gemini-2.5-flash-image": {
            id: "gemini-2.5-flash-image",
            type: "image",
            name: "Nano Banana",
            tool_call: false,
            release_date: "2025-10-02",
            modalities: { input: ["text", "image"], output: ["text", "image"] },
          },
          "lyria-3-pro-preview": {
            id: "lyria-3-pro-preview",
            name: "Lyria 3 Pro Preview",
            tool_call: false,
            release_date: "2026-03-25",
            modalities: { input: ["text"], output: ["text", "audio"] },
          },
          "gemini-3.1-flash-tts-preview": {
            id: "gemini-3.1-flash-tts-preview",
            type: "speech",
            name: "Gemini 3.1 Flash TTS Preview",
            tool_call: false,
            release_date: "2026-04-15",
            modalities: { input: ["text"], output: ["audio"] },
          },
          "gemini-3.5-live-translate-preview": {
            id: "gemini-3.5-live-translate-preview",
            type: "realtime",
            name: "Gemini 3.5 Live Translate Preview",
            tool_call: false,
            release_date: "2026-06-09",
            modalities: { input: ["audio"], output: ["audio", "text"] },
          },
          "deep-research-preview-04-2026": {
            id: "deep-research-preview-04-2026",
            name: "Deep Research Preview",
            tool_call: true,
            release_date: "2026-04-21",
            modalities: { input: ["text"], output: ["text"] },
          },
        },
      },
    };

    const google403 = new Response(
      JSON.stringify({
        error: {
          code: 403,
          status: "PERMISSION_DENIED",
          message: "Generative Language API has not been used.",
          details: [{ reason: "SERVICE_DISABLED" }],
        },
      }),
      { status: 403, headers: { "content-type": "application/json" } },
    );

    const { fetcher } = web({
      "https://api.openai.com/v1/models": openAIListing(["gpt-5"]),
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000":
        google403,
      [MODELS_DEV]: modelsDevGoogle,
    });

    const catalogue = createModelCatalogue({
      model: { provider: "openai", defaultModel: "gpt-5" },
      apiKey: async () => "sk-openai-primary",
      webOAuthToken: async (p) =>
        p === "google" ? { accessToken: "ya29.google-403" } : null,
      environment: {},
      fetch: fetcher,
      log: () => undefined,
    });

    const read = await catalogue.read();
    const googleModels = read.models.filter((m) => m.provider === "google");
    const googleIds = googleModels.map((m) => m.id);

    // Top 6 must be the newest Dec/Nov/Oct/Sep 2026 models in exact newest-first order.
    expect(googleIds.slice(0, 6)).toEqual([
      "google/gemini-helium",
      "google/gemini-4-neon",
      "google/gemini-4-hydrogen",
      "google/gemini-4-carbon",
      "google/gemini-4-argon",
      "google/gemini-3.8-flash",
    ]);
    expect(googleModels[0]).toMatchObject({
      id: "google/gemini-helium",
      label: "Gemini Helium",
      provider: "google",
      providerLabel: "Google Gemini",
      vendor: "google",
      efforts: ["minimal", "low", "medium", "high", "xhigh"],
    });
    expect(googleModels[1]).toMatchObject({
      id: "google/gemini-4-neon",
      label: "Gemini 4 Neon",
      efforts: ["low", "medium", "high", "xhigh"],
    });

    // Non-chat models stay excluded.
    for (const excluded of [
      "google/gemini-embedding-2",
      "google/gemini-2.5-flash-image",
      "google/lyria-3-pro-preview",
      "google/gemini-3.1-flash-tts-preview",
      "google/gemini-3.5-live-translate-preview",
      "google/deep-research-preview-04-2026",
    ]) {
      expect(googleIds).not.toContain(excluded);
    }

    expect(await catalogue.allows("google/gemini-helium")).toBe(true);
    expect(
      await catalogue.choose({ model: "google/gemini-helium", effort: "high" }),
    ).toEqual({
      model: "google/gemini-helium",
      provider: "google",
      label: "Gemini Helium",
      effort: "high",
      listed: true,
    });
  });

  test("surfaces latest Google Gemini models newest-first even when both /v1beta/models (403) and models.dev (503) are unavailable", async () => {
    const { fetcher } = web({
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000":
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              status: "PERMISSION_DENIED",
              message: "API disabled",
              details: [{ reason: "SERVICE_DISABLED" }],
            },
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
      [MODELS_DEV]: new Response("offline", { status: 503 }),
    });

    const catalogue = createModelCatalogue({
      model: { provider: "google", defaultModel: "gemini-2.5-flash" },
      apiKey: async () => null,
      webOAuthToken: async (p) =>
        p === "google" ? { accessToken: "ya29.google-offline-test" } : null,
      environment: {},
      fetch: fetcher,
      log: () => undefined,
    });

    const read = await catalogue.read();
    const ids = read.models.map((m) => m.id);
    expect(read.choosable).toBe(true);
    expect(ids.slice(0, 6)).toEqual([
      "gemini-helium",
      "gemini-4-neon",
      "gemini-4-hydrogen",
      "gemini-4-carbon",
      "gemini-4-argon",
      "gemini-3.8-flash",
    ]);
    for (const excluded of [
      "gemini-embedding-2",
      "gemini-2.5-flash-image",
      "lyria-3-pro-preview",
      "gemini-3.1-flash-tts-preview",
    ]) {
      expect(ids).not.toContain(excluded);
    }
  });

  test("selecting google/gemini-helium and google/gemini-4-neon runs end-to-end through buildAgents", async () => {
    const requestedUrls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      const sse = `data: ${JSON.stringify({
        candidates: [
          {
            content: {
              role: "model",
              parts: [{ text: "hello from next-gen" }],
            },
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
      const bot: RegisteredAgent = {
        id: "bot-gemini-next",
        name: "GeminiNextBot",
        type: "built_in",
        systemPrompt: "Be concise.",
      };
      for (const picked of [
        { model: "google/gemini-helium", expectedId: "gemini-helium" },
        { model: "google/gemini-4-neon", expectedId: "gemini-4-neon" },
      ]) {
        requestedUrls.length = 0;
        const agents = await buildAgents(
          [bot],
          { provider: "openai", defaultModel: "gpt-4.1" },
          "sk-openai-primary",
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
          async () => ({
            model: picked.model,
            provider: "google",
            effort: "high",
            listed: true,
          }),
          undefined,
          undefined,
          undefined,
          async (p) =>
            p === "google" ? { accessToken: "ya29.next-gen-oauth" } : null,
          async () => null,
        );
        const events = await lastValueFrom(
          agents["bot-gemini-next"]!.run({
            threadId: `t-${picked.expectedId}`,
            runId: `r-${picked.expectedId}`,
            messages: [{ id: "m-1", role: "user", content: "hi" }],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          }).pipe(toArray()),
        );
        expect(events.some((e) => e.type === EventType.RUN_FINISHED)).toBe(
          true,
        );
        expect(requestedUrls[0]).toContain(
          `/models/${picked.expectedId}:streamGenerateContent?alt=sse`,
        );
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
