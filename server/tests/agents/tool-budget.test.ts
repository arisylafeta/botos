import { describe, expect, test } from "bun:test";
import { EventType } from "@ag-ui/client";
import { REQUEST_APP_CONNECT_TOOL } from "@openbot/shared/connect-prompt";
import { MODEL_TOOL_LIMIT } from "@openbot/shared/model-tool-limit";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { lastValueFrom, toArray } from "rxjs";
import { z } from "zod";
import {
  buildAgents,
  extractToolBudgetQuery,
  fitTurnTools,
} from "../../src/agent-builder";

function makeAppTool(
  server: string,
  action: string,
  options?: { reads?: boolean; description?: string },
): GrantedTool {
  return {
    name: `mcp__${server}__${action}`,
    ref: `${server}/${action}`,
    searchable: true,
    ...(options?.reads ? { reads: true } : {}),
    description: options?.description ?? `${action} on ${server}`,
    parameters: z.object({ q: z.string().optional() }),
    execute: async () => "ok",
  };
}

function makeCoreTool(name: string): GrantedTool {
  return {
    name,
    ref: `core/${name}`,
    description: `Core tool ${name}`,
    parameters: z.object({}),
    execute: async () => "ok",
  };
}

describe("tool-budget guard (B4: fitToolLimit wired in agent-builder & pi-agent)", () => {
  test("extractToolBudgetQuery combines last user message and recent request_app_connect { app, reason }", () => {
    const query = extractToolBudgetQuery([
      { id: "u1", role: "user", content: "Check my open pull requests" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "tc-1",
            type: "function",
            function: {
              name: REQUEST_APP_CONNECT_TOOL,
              arguments: JSON.stringify({
                app: "composio-github",
                reason: "Read open GitHub pull requests and issues",
              }),
            },
          },
        ],
      },
      {
        id: "t1",
        role: "tool",
        toolCallId: "tc-1",
        content: JSON.stringify({
          status: "connected",
          app: "composio-github",
          serverId: "composio-github",
        }),
      },
    ]);

    expect(query).toContain("Check my open pull requests");
    expect(query).toContain("composio-github");
    expect(query).toContain("github");
    expect(query).toContain("Read open GitHub pull requests and issues");
  });

  test("subtracts pause/computer/artifact input.tools from MODEL_TOOL_LIMIT and keeps newly connected app tools first", () => {
    const coreTools = [
      makeCoreTool("discover_apps"),
      makeCoreTool("browse_skill_marketplace"),
    ];
    // 140 unrelated Shopify tools that would normally flood the cap
    const shopifyTools = Array.from({ length: 140 }, (_, i) =>
      makeAppTool("composio-shopify", `SHOPIFY_ACTION_${i}`, {
        reads: i % 2 === 0,
        description: `Manage shopify catalog item ${i}`,
      }),
    );
    // Newly connected GitHub tools
    const githubTools = [
      makeAppTool("composio-github", "GITHUB_LIST_PULL_REQUESTS", {
        reads: true,
        description: "List open pull requests in a GitHub repository",
      }),
      makeAppTool("composio-github", "GITHUB_LIST_ISSUES", {
        reads: true,
        description: "List issues in a GitHub repository",
      }),
    ];

    // 28 pause + computer + gallery + artifact tools added in server/src/index.ts
    const inputTools = Array.from({ length: 28 }, (_, i) => ({
      name: `surface_tool_${i}`,
    }));

    const result = fitTurnTools({
      tools: [...coreTools, ...shopifyTools, ...githubTools],
      inputTools,
      messages: [
        { id: "u1", role: "user", content: "What PRs need my review?" },
        {
          id: "a1",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "tc-gh",
              type: "function",
              function: {
                name: REQUEST_APP_CONNECT_TOOL,
                arguments: JSON.stringify({
                  app: "composio-github",
                  reason: "List GitHub pull requests awaiting review",
                }),
              },
            },
          ],
        },
        {
          id: "t1",
          role: "tool",
          toolCallId: "tc-gh",
          content: JSON.stringify({
            status: "connected",
            app: "composio-github",
            serverId: "composio-github",
          }),
        },
      ],
    });

    // Total tools (server + inputTools) never exceeds MODEL_TOOL_LIMIT (128)
    expect(result.totalToolCount).toBeLessThanOrEqual(MODEL_TOOL_LIMIT);
    expect(result.kept.length).toBe(MODEL_TOOL_LIMIT - inputTools.length);
    expect(result.later.size).toBe(
      coreTools.length +
        shopifyTools.length +
        githubTools.length -
        result.kept.length,
    );

    const keptNames = new Set(result.kept.map((t) => t.name));
    // Core tools survive
    expect(keptNames.has("discover_apps")).toBe(true);
    // Newly connected GitHub tools survive ahead of 140 Shopify tools
    expect(
      keptNames.has("mcp__composio-github__GITHUB_LIST_PULL_REQUESTS"),
    ).toBe(true);
    expect(keptNames.has("mcp__composio-github__GITHUB_LIST_ISSUES")).toBe(
      true,
    );
  });

  test("buildAgents enforces MODEL_TOOL_LIMIT end-to-end and passes dropped tools into grantedToolGuidance as later", async () => {
    const prevBaseUrl = process.env.OPENAI_BASE_URL;
    const prevRuntime = process.env.SUPABOTS_RUNTIME;
    const prevProvider = process.env.SUPABOTS_PROVIDER;
    delete process.env.SUPABOTS_RUNTIME;
    delete process.env.SUPABOTS_PROVIDER;

    let capturedToolNames: string[] = [];
    let capturedSystemPrompt = "";

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          messages?: { role?: string; content?: string }[];
          tools?: { function?: { name?: string } }[];
        };
        const sys = body.messages?.find(
          (m) => m.role === "system" || m.role === "developer",
        );
        capturedSystemPrompt =
          typeof sys?.content === "string" ? sys.content : "";
        capturedToolNames = (body.tools ?? [])
          .map((t) => t.function?.name ?? "")
          .filter(Boolean);
        const sse = [
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-4.1", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "gpt-4.1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(sse, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.port}/v1`;

    try {
      const manyTools: GrantedTool[] = [
        ...Array.from({ length: 135 }, (_, i) =>
          makeAppTool("composio-shopify", `SHOPIFY_OP_${i}`, { reads: true }),
        ),
        makeAppTool("composio-github", "GITHUB_LIST_PULL_REQUESTS", {
          reads: true,
          description: "List GitHub pull requests",
        }),
      ];

      const surfaceTools = Array.from({ length: 20 }, (_, i) => ({
        name: `pause_or_artifact_${i}`,
        description: `Surface tool ${i}`,
        parameters: { type: "object", properties: {} },
      }));

      const agents = await buildAgents(
        [
          {
            id: "bot-budget",
            name: "Budget Bot",
            type: "built_in",
            systemPrompt: "Be helpful.",
          },
        ],
        { provider: "openai", defaultModel: "gpt-4.1" },
        "sk-test-key",
        undefined,
        async () => manyTools,
      );

      const events = await lastValueFrom(
        agents["bot-budget"]!.run({
          threadId: "t-budget",
          runId: "r-budget",
          messages: [
            { id: "u1", role: "user", content: "Check my PRs" },
            {
              id: "a1",
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "tc-c1",
                  type: "function",
                  function: {
                    name: REQUEST_APP_CONNECT_TOOL,
                    arguments: JSON.stringify({
                      app: "composio-github",
                      reason: "Check GitHub pull requests",
                    }),
                  },
                },
              ],
            },
            {
              id: "tr1",
              role: "tool",
              toolCallId: "tc-c1",
              content: JSON.stringify({
                status: "connected",
                app: "composio-github",
                serverId: "composio-github",
              }),
            },
          ],
          tools: surfaceTools,
          context: [],
          state: {},
          forwardedProps: {},
        }).pipe(toArray()),
      );

      expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
      expect(capturedToolNames.length).toBeLessThanOrEqual(MODEL_TOOL_LIMIT);
      expect(capturedToolNames).toContain(
        "mcp__composio-github__GITHUB_LIST_PULL_REQUESTS",
      );
      // A full catalog must not crowd out the per-turn built-ins
      expect(capturedToolNames).toContain("delegate_subagent");
      // Dropped tools are reported via grantedToolGuidance's `later` set
      expect(capturedSystemPrompt).toContain(
        "tools offered on a turn that needs them",
      );
    } finally {
      server.stop(true);
      if (prevBaseUrl !== undefined) process.env.OPENAI_BASE_URL = prevBaseUrl;
      else delete process.env.OPENAI_BASE_URL;
      if (prevRuntime !== undefined) process.env.SUPABOTS_RUNTIME = prevRuntime;
      else delete process.env.SUPABOTS_RUNTIME;
      if (prevProvider !== undefined)
        process.env.SUPABOTS_PROVIDER = prevProvider;
      else delete process.env.SUPABOTS_PROVIDER;
    }
  });
});
