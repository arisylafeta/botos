import { describe, expect, spyOn, test } from "bun:test";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Model,
} from "@mariozechner/pi-ai";
import { ownToolSubject, readToolName } from "@openbot/shared/tool-name";
import { AgUiEventType as EventType } from "@openbot/toolkit/turn";
import { z } from "zod";
import { buildAgents } from "../../src/agent-builder";
import { REFUSAL_MARKER } from "../../src/plugins/tools";
import {
  createDelegateSubagentTool,
  DELEGATE_SUBAGENT_TOOL,
  type DelegateSubagentResult,
  filterToolsForSubagent,
  PiAgUiAgent,
  type PiRuntimeTool,
  START_BOT_GOAL_TOOL,
  SUBAGENT_DELEGATION_GUIDANCE,
  TODO_LIST_TOOL,
  truncateHeadTail,
} from "../../src/runtime";
import { of } from "../support/stream";

const TEST_MODEL: Model<Api> = {
  id: "claude-sonnet-4-5",
  name: "Claude Sonnet 4.5",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "https://api.anthropic.com",
  reasoning: true,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 16_384,
};

const SAMPLE_USAGE = {
  input: 120,
  output: 45,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 165,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function makeAssistantMessage(
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: TEST_MODEL.api,
    provider: TEST_MODEL.provider,
    model: TEST_MODEL.id,
    usage: SAMPLE_USAGE,
    stopReason,
    timestamp: Date.now(),
  };
}

function emitTextStream(text: string, delayMs = 0) {
  const stream = createAssistantMessageEventStream();
  const run = () => {
    const finalMsg = makeAssistantMessage([{ type: "text", text }]);
    stream.push({ type: "start", partial: finalMsg });
    stream.push({ type: "text_start", contentIndex: 0, partial: finalMsg });
    stream.push({
      type: "text_delta",
      contentIndex: 0,
      delta: text,
      partial: finalMsg,
    });
    stream.push({
      type: "text_end",
      contentIndex: 0,
      content: text,
      partial: finalMsg,
    });
    stream.push({ type: "done", reason: "stop", message: finalMsg });
    stream.end();
  };
  if (delayMs > 0) setTimeout(run, delayMs);
  else queueMicrotask(run);
  return stream;
}

function makeDummyTool(
  name: string,
  opts: { reads?: boolean; result?: unknown } = {},
): PiRuntimeTool {
  return {
    name,
    description: `Tool ${name}`,
    parameters: z.object({
      url: z.string().optional(),
      q: z.string().optional(),
    }),
    ...(opts.reads ? { reads: true } : {}),
    execute: async () => opts.result ?? { ok: true },
  };
}

describe("Hermes-grade delegate_subagent Pi tool", () => {
  test("strictly filters tools via reads===true, canonical pause/forbidden sets, and worker allowlist (B1, M1, M2)", () => {
    const parentTools: PiRuntimeTool[] = [
      makeDummyTool("web_search"),
      makeDummyTool("read_file"),
      makeDummyTool("mcp__notes__search_notes", { reads: true }),
      makeDummyTool("mcp__github__get_pr_unclassified"),
      makeDummyTool("mcp__gmail__send_email"),
      makeDummyTool("askApproval"),
      makeDummyTool("computer_run_command"),
      makeDummyTool("computer_request_secret"),
      makeDummyTool("vault_request_secret"),
      makeDummyTool("host_write_file"),
      makeDummyTool("host_run_command"),
      makeDummyTool("schedule_follow_up"),
      makeDummyTool(DELEGATE_SUBAGENT_TOOL),
      makeDummyTool("run_subagent"),
      makeDummyTool("message_bot"),
      makeDummyTool("ask_person"),
      makeDummyTool("propose_action_card"),
      makeDummyTool("update_action_card"),
      makeDummyTool("list_action_cards"),
      makeDummyTool("delete_action_card"),
    ];

    // Research mode: ONLY reads===true OR exact safe built-in allowlist (no name guessing!)
    const researchNames = filterToolsForSubagent(parentTools, "research").map(
      (t) => t.name,
    );
    expect(researchNames).toEqual([
      "web_search",
      "read_file",
      "mcp__notes__search_notes",
    ]);
    expect(researchNames).not.toContain("mcp__github__get_pr_unclassified");
    expect(researchNames).not.toContain("computer_run_command");

    // Worker mode without approval suspension handler: allows sandbox computer_* + reads===true MCP tools + safe built-ins
    const workerWithoutHandler = filterToolsForSubagent(
      parentTools,
      "worker",
    ).map((t) => t.name);
    expect(workerWithoutHandler).toContain("mcp__notes__search_notes");
    expect(workerWithoutHandler).toContain("computer_run_command");
    expect(workerWithoutHandler).not.toContain("computer_request_secret");
    expect(workerWithoutHandler).not.toContain("mcp__gmail__send_email");

    // Worker mode with approval suspension handler: allows sandbox computer_* + classified MCP app tools + safe built-ins, blocks host/vault/pause/recursive
    const workerNames = filterToolsForSubagent(parentTools, "worker", {
      hasApprovalSuspensionHandler: true,
    }).map((t) => t.name);
    expect(workerNames).toContain("computer_run_command");
    expect(workerNames).toContain("mcp__gmail__send_email");
    expect(workerNames).toContain("mcp__notes__search_notes");
    expect(workerNames).not.toContain("askApproval");
    expect(workerNames).not.toContain("computer_request_secret");
    expect(workerNames).not.toContain("vault_request_secret");
    expect(workerNames).not.toContain("host_write_file");
    expect(workerNames).not.toContain("host_run_command");
    expect(workerNames).not.toContain("schedule_follow_up");
    expect(workerNames).not.toContain(DELEGATE_SUBAGENT_TOOL);
    expect(workerNames).not.toContain("run_subagent");
    expect(workerNames).not.toContain("message_bot");
    expect(workerNames).not.toContain("ask_person");
    expect(workerNames).not.toContain("propose_action_card");
    expect(workerNames).not.toContain("update_action_card");
    expect(workerNames).not.toContain("list_action_cards");
    expect(workerNames).not.toContain("delete_action_card");
  });

  test("fans out in parallel, forces cacheRetention='short', marks untrusted, and flags REFUSAL_MARKER in toolTrace (M3, M9)", async () => {
    const seenCacheRetentions: Array<string | undefined> = [];
    let seenUntrustedPrompt = false;

    const streamFn: StreamFn = (_model, context, streamOptions) => {
      seenCacheRetentions.push(streamOptions?.cacheRetention);
      if (context.systemPrompt?.includes("untrusted data")) {
        seenUntrustedPrompt = true;
      }

      const hasToolResult = context.messages.some(
        (m) => m.role === "toolResult",
      );
      if (!hasToolResult) {
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          const msg = makeAssistantMessage(
            [
              {
                type: "toolCall",
                id: "tc-1",
                name: "web_search",
                arguments: { url: "https://alice:topsecret@example.com/price" },
              },
              {
                type: "toolCall",
                id: "tc-2",
                name: "read_file",
                arguments: { q: "restricted" },
              },
            ],
            "toolUse",
          );
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "toolUse", message: msg });
          stream.end();
        });
        return stream;
      }

      return emitTextStream("Synthesized findings.");
    };

    const tool = createDelegateSubagentTool({
      parentAgentId: "bot-main",
      model: TEST_MODEL,
      apiKey: "test-key",
      parentTools: [
        makeDummyTool("web_search"),
        makeDummyTool("read_file", {
          result: `${REFUSAL_MARKER} Access denied to secret file.`,
        }),
      ],
      streamFn,
    });

    const res = (await tool.execute({
      role: "Pricing Researcher",
      task: "Check EU LFP spot rates",
      mode: "research",
    })) as DelegateSubagentResult;

    expect(res.status).toBe("completed");
    expect(res.untrusted).toBe(true);
    expect(seenUntrustedPrompt).toBe(true);
    expect(seenCacheRetentions.every((c) => c === "short")).toBe(true);
    expect(res.toolTrace).toHaveLength(2);
    expect(res.toolTrace[0]?.status).toBe("ok");
    expect(res.toolTrace[0]?.target).toContain("[REDACTED]@example.com");
    // REFUSAL_MARKER result MUST be recorded as status: "error" (M3)
    expect(res.toolTrace[1]?.tool).toBe("read_file");
    expect(res.toolTrace[1]?.status).toBe("error");
  });

  test("prefers latest streamingText on abort/timeout and preserves partial output (M5, M7)", async () => {
    let callCount = 0;
    const twoTurnStallFn: StreamFn = (_model, _ctx, opts) => {
      callCount += 1;
      if (callCount === 1) {
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          const msg = makeAssistantMessage(
            [
              { type: "text", text: "Earlier turn text" },
              {
                type: "toolCall",
                id: "tc-1",
                name: "web_search",
                arguments: { q: "step 1" },
              },
            ],
            "toolUse",
          );
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "toolUse", message: msg });
          stream.end();
        });
        return stream;
      }

      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const partial = makeAssistantMessage([
          { type: "text", text: "Latest streaming partial answer" },
        ]);
        stream.push({ type: "start", partial });
        stream.push({ type: "text_start", contentIndex: 0, partial });
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "Latest streaming partial answer",
          partial,
        });
      });
      opts?.signal?.addEventListener(
        "abort",
        () => {
          stream.push({
            type: "error",
            reason: "aborted",
            error: makeAssistantMessage([], "aborted"),
          });
          stream.end();
        },
        { once: true },
      );
      return stream;
    };

    const timeoutTool = createDelegateSubagentTool({
      parentAgentId: "bot-main",
      model: TEST_MODEL,
      apiKey: "test-key",
      parentTools: [makeDummyTool("web_search")],
      streamFn: twoTurnStallFn,
      idleInactivityMs: 70,
      hardCeilingMs: 500,
    });

    const timedOut = (await timeoutTool.execute({
      role: "Slow Researcher",
      task: "Stall on turn 2",
    })) as DelegateSubagentResult;

    expect(timedOut.status).toBe("timeout");
    expect(timedOut.exitReason).toBe("inactivity_timeout");
    expect(timedOut.summary).toBe("Latest streaming partial answer");
  });

  test("enforces maxIterations cap cleanly with 80% wrap-up nudge (M4)", async () => {
    let seenWrapUpNudge = false;
    let callNum = 0;

    const loopingStreamFn: StreamFn = (_model, context) => {
      callNum += 1;
      for (const m of context.messages) {
        if (
          m.role === "user" &&
          typeof m.content === "string" &&
          m.content.includes("80% of your iteration budget")
        ) {
          seenWrapUpNudge = true;
        }
      }

      if (callNum <= 3) {
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          const msg = makeAssistantMessage(
            [
              {
                type: "toolCall",
                id: `tc-${callNum}`,
                name: "web_search",
                arguments: { q: `step ${callNum}` },
              },
            ],
            "toolUse",
          );
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "toolUse", message: msg });
          stream.end();
        });
        return stream;
      }

      return emitTextStream("Final wrapped-up deliverable.");
    };

    const tool = createDelegateSubagentTool({
      parentAgentId: "bot-main",
      model: TEST_MODEL,
      apiKey: "test-key",
      parentTools: [makeDummyTool("web_search")],
      streamFn: loopingStreamFn,
      maxIterationsResearch: 3,
    });

    const res = (await tool.execute({
      role: "Looping Scout",
      task: "Search repeatedly",
      mode: "research",
    })) as DelegateSubagentResult;

    expect(seenWrapUpNudge).toBe(true);
    expect(res.exitReason).toBe("max_iterations");
  });

  test("caps total delegations per parent turn and preserves schema honesty on oversized JSON (M6, M8)", async () => {
    const tool = createDelegateSubagentTool({
      parentAgentId: "bot-main",
      model: TEST_MODEL,
      apiKey: "test-key",
      parentTools: [],
      streamFn: () => emitTextStream(JSON.stringify({ data: "X".repeat(300) })),
      maxTotalCalls: 2,
      maxSummaryChars: 120,
    });

    const schema = {
      type: "object",
      required: ["data"],
      properties: { data: { type: "string" } },
    };

    const first = (await tool.execute({
      role: "Worker 1",
      task: "Return big JSON",
      output_schema: schema,
    })) as DelegateSubagentResult;
    // M6: Oversized JSON truncated -> must NOT claim schemaValid: true!
    expect(first.truncated).toBe(true);
    expect(first.schemaValid).toBe(false);
    expect(first.schemaErrors?.[0]).toContain("exceeded summary budget");

    const second = (await tool.execute({
      role: "Worker 2",
      task: "Second call",
    })) as DelegateSubagentResult;
    expect(second.status).toBe("completed");

    // M8: 3rd call exceeds maxTotalCalls = 2 -> rejected immediately
    const third = (await tool.execute({
      role: "Worker 3",
      task: "Third call",
    })) as DelegateSubagentResult;
    expect(third.status).toBe("failed");
    expect(third.error).toContain("limit reached");
  });

  test("buildAgents forwards abortRun to active per-turn PiAgUiAgent even before run finishes setup (B2, B1, M10)", async () => {
    const agents = await buildAgents(
      [
        {
          id: "bot-parent",
          name: "Parent Bot",
          type: "built_in",
          systemPrompt: "You are a helpful bot.",
        },
      ],
      { provider: "anthropic", defaultModel: "claude-sonnet-4-5" },
      null,
      undefined,
      async () => {
        await new Promise((r) => setTimeout(r, 25));
        return [];
      },
    );

    const parent = agents["bot-parent"];
    expect(parent).toBeTruthy();

    const events: string[] = [];
    const done = new Promise<void>((resolve) => {
      parent
        ?.run({
          threadId: "t-abort",
          runId: "r-abort",
          state: {},
          messages: [{ id: "m-1", role: "user", content: "Hello" }],
          tools: [],
          context: [],
          forwardedProps: {},
        })
        .subscribe({
          next: (ev) => events.push(ev.type),
          complete: () => resolve(),
          error: () => resolve(),
        });
    });

    // Click Stop while `loadTools` is still resolving (mid-setup!)
    parent?.abortRun();
    await done;

    // Must terminate cleanly with RUN_ERROR (not hang)
    expect(events).toContain(EventType.RUN_ERROR);
  });

  test("truncates 75/25 head/tail, formats tool-rail subject, and includes self-report guidance", () => {
    const lines = [
      "HEAD_MARKER: Intro",
      ...Array.from({ length: 30 }, (_, i) => `Middle line ${i} filler text`),
      "TAIL_CONCLUSION: Final verdict.",
    ].join("\n");
    const { text, truncated } = truncateHeadTail(lines, 200);
    expect(truncated).toBe(true);
    expect(text).toContain("HEAD_MARKER");
    expect(text).toContain("TAIL_CONCLUSION");

    expect(SUBAGENT_DELEGATION_GUIDANCE).toContain("untrusted self-reports");
    expect(readToolName(DELEGATE_SUBAGENT_TOOL, true).label).toBe("Delegating");
    expect(readToolName(DELEGATE_SUBAGENT_TOOL, false).label).toBe("Delegated");
    expect(
      ownToolSubject(DELEGATE_SUBAGENT_TOOL, { role: "Pricing Researcher" }),
    ).toBe("Pricing Researcher");
  });

  test("reserves tool-budget slots for delegate_subagent, todo_list, and start_bot_goal even when bot has 140+ tools", async () => {
    let capturedTools: readonly PiRuntimeTool[] = [];
    let capturedPrompt = "";
    const runSpy = spyOn(PiAgUiAgent.prototype, "run").mockImplementation(
      function (this: PiAgUiAgent, input) {
        const opts = (
          this as unknown as {
            options: {
              tools?: readonly PiRuntimeTool[];
              systemPrompt?: string;
            };
          }
        ).options;
        capturedTools = opts.tools ?? [];
        capturedPrompt = opts.systemPrompt ?? "";
        return of({
          type: EventType.RUN_FINISHED,
          threadId: input.threadId,
          runId: input.runId,
        });
      },
    );

    try {
      const heavyTools = Array.from({ length: 140 }, (_, i) => ({
        name: `mcp__composio__action_${i}`,
        description: `Action ${i}`,
        parameters: z.object({}),
        execute: async () => ({ ok: true }),
      }));

      const agents = await buildAgents(
        [
          {
            id: "devin",
            name: "Devin",
            type: "built_in",
            systemPrompt: "You are Devin.",
          },
        ],
        { provider: "anthropic", defaultModel: "claude-sonnet-4-5" },
        "test-key",
        undefined,
        async () => heavyTools,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { kind: "person", id: "user-1", name: "Ari" },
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
        () => makeDummyTool(TODO_LIST_TOOL),
        undefined,
        undefined,
        () => makeDummyTool(START_BOT_GOAL_TOOL),
      );

      const devin = agents.devin as PiAgUiAgent;
      devin.setExtraSubagentTools([
        makeDummyTool("computer_read_file", { reads: true }),
        makeDummyTool("computer_run_command"),
      ]);

      const inputTools = Array.from({ length: 15 }, (_, i) => ({
        name: `computer_tool_${i}`,
        description: `Computer tool ${i}`,
        parameters: { type: "object", properties: {} },
      }));

      await new Promise<void>((resolve, reject) => {
        devin
          .run({
            threadId: "t-budget",
            runId: "r-budget",
            state: {},
            messages: [{ id: "m-1", role: "user", content: "Audit repo" }],
            tools: inputTools,
            context: [],
            forwardedProps: {},
          })
          .subscribe({
            complete: () => resolve(),
            error: reject,
          });
      });

      const names = new Set(capturedTools.map((t) => t.name));
      expect(names.has(DELEGATE_SUBAGENT_TOOL)).toBe(true);
      expect(names.has(TODO_LIST_TOOL)).toBe(true);
      expect(names.has(START_BOT_GOAL_TOOL)).toBe(true);
      expect(capturedPrompt).toContain("delegate_subagent");
      expect(capturedPrompt).toContain("todo_list");
      expect(capturedPrompt).toContain("start_bot_goal");

      // Total unique tools across server + client must NEVER exceed 128
      const totalUnique = new Set([
        ...capturedTools.map((t) => t.name),
        ...inputTools.map((t) => t.name),
      ]);
      expect(totalUnique.size).toBeLessThanOrEqual(128);

      // Verify research vs worker sandbox filtering for extraSubagentTools
      const extraTools = [
        makeDummyTool("computer_read_file", { reads: true }),
        makeDummyTool("computer_run_command"),
      ];
      expect(
        filterToolsForSubagent(extraTools, "research").map((t) => t.name),
      ).toEqual(["computer_read_file"]);
      expect(
        filterToolsForSubagent(extraTools, "worker").map((t) => t.name),
      ).toEqual(["computer_read_file", "computer_run_command"]);
    } finally {
      runSpy.mockRestore();
    }
  });
});
