import { describe, expect, test } from "bun:test";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import {
  type Api,
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Model,
} from "@mariozechner/pi-ai";
import { ownToolSubject, readToolName } from "@openbot/shared/tool-name";
import { z } from "zod";
import {
  createDelegateSubagentTool,
  DELEGATE_SUBAGENT_TOOL,
  type DelegateSubagentResult,
  filterToolsForSubagent,
  isReadOnlyToolName,
  type PiRuntimeTool,
  SUBAGENT_DELEGATION_GUIDANCE,
  truncateHeadTail,
} from "../../src/runtime";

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

function makeDummyTool(name: string): PiRuntimeTool {
  return {
    name,
    description: `Tool ${name}`,
    parameters: z.object({
      url: z.string().optional(),
      q: z.string().optional(),
    }),
    execute: async () => ({ ok: true }),
  };
}

describe("Hermes-grade delegate_subagent Pi tool", () => {
  test("filters tools for max-depth=1, non-interactive approval safety, and research vs worker mode", () => {
    const parentTools: PiRuntimeTool[] = [
      makeDummyTool("web_search"),
      makeDummyTool("read_file"),
      makeDummyTool("mcp__notes__search_notes"),
      makeDummyTool("mcp__github__get_pull_request"),
      makeDummyTool("mcp__gmail__send_email"),
      makeDummyTool("confirm_write"),
      makeDummyTool("vault_request_secret"),
      makeDummyTool("request_approval"),
      makeDummyTool(DELEGATE_SUBAGENT_TOOL),
      makeDummyTool("subagent"),
      makeDummyTool("propose_action_card"),
    ];

    const researchNames = filterToolsForSubagent(parentTools, "research").map(
      (t) => t.name,
    );
    expect(researchNames).toEqual([
      "web_search",
      "read_file",
      "mcp__notes__search_notes",
      "mcp__github__get_pull_request",
    ]);

    const workerNames = filterToolsForSubagent(parentTools, "worker").map(
      (t) => t.name,
    );
    expect(workerNames).toContain("mcp__gmail__send_email");
    expect(workerNames).not.toContain(DELEGATE_SUBAGENT_TOOL);
    expect(workerNames).not.toContain("confirm_write");
    expect(workerNames).not.toContain("vault_request_secret");
    expect(workerNames).not.toContain("request_approval");
    expect(workerNames).not.toContain("propose_action_card");

    expect(isReadOnlyToolName("mcp__slack__post_message")).toBe(false);
    expect(isReadOnlyToolName("mcp__stripe__list_invoices")).toBe(true);
  });

  test("fans out in parallel, forces 5m cacheRetention='short', and captures rich telemetry + redacted toolTrace", async () => {
    const seenCacheRetentions: Array<string | undefined> = [];
    const seenToolSets: string[][] = [];

    const streamFn: StreamFn = (_model, context, streamOptions) => {
      seenCacheRetentions.push(streamOptions?.cacheRetention);
      seenToolSets.push((context.tools ?? []).map((t) => t.name));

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
            ],
            "toolUse",
          );
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "toolUse", message: msg });
          stream.end();
        });
        return stream;
      }

      const firstUser = context.messages.find((m) => m.role === "user");
      const prompt =
        typeof firstUser?.content === "string" ? firstUser.content : "";
      return emitTextStream(`Verified summary for ${prompt}`, 10);
    };

    const tool = createDelegateSubagentTool({
      parentAgentId: "bot-main",
      model: TEST_MODEL,
      apiKey: "test-key",
      parentTools: [
        makeDummyTool("web_search"),
        makeDummyTool("confirm_write"),
        makeDummyTool(DELEGATE_SUBAGENT_TOOL),
      ],
      streamFn,
    });

    const results = (await Promise.all([
      tool.execute({
        role: "Pricing Researcher",
        task: "Check EU LFP spot rates",
        context: "Reference period Q4 2026",
        mode: "research",
      }),
      tool.execute({
        role: "Logistics Analyst",
        task: "Check Rotterdam ADR rates",
        mode: "research",
      }),
    ])) as DelegateSubagentResult[];

    expect(results).toHaveLength(2);
    for (const r of results) {
      expect(r.subagentId.startsWith("sub-")).toBe(true);
      expect(r.status).toBe("completed");
      expect(r.exitReason).toBe("completed");
      expect(r.truncated).toBe(false);
      expect(r.apiCalls).toBe(2);
      expect(r.tokens).toEqual({ input: 240, output: 90 });
      expect(r.toolTrace).toHaveLength(1);
      expect(r.toolTrace[0]?.tool).toBe("web_search");
      expect(r.toolTrace[0]?.status).toBe("ok");
      expect(r.toolTrace[0]?.target).not.toContain("topsecret");
      expect(r.toolTrace[0]?.target).toContain("[REDACTED]@example.com");
    }

    expect(seenCacheRetentions.every((c) => c === "short")).toBe(true);
    for (const names of seenToolSets) {
      expect(names).toEqual(["web_search"]);
    }
  });

  test("preserves partial assistant output on inactivity timeout and parent abort (zero-loss)", async () => {
    const slowPartialStreamFn: StreamFn = (_model, _ctx, opts) => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const partial = makeAssistantMessage([
          { type: "text", text: "Partial findings before stall" },
        ]);
        stream.push({ type: "start", partial });
        stream.push({ type: "text_start", contentIndex: 0, partial });
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "Partial findings before stall",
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
      parentTools: [],
      streamFn: slowPartialStreamFn,
      idleInactivityMs: 60,
      hardCeilingMs: 500,
    });

    const timedOut = (await timeoutTool.execute({
      role: "Slow Researcher",
      task: "Stall mid-stream",
    })) as DelegateSubagentResult;

    expect(timedOut.status).toBe("timeout");
    expect(timedOut.exitReason).toBe("inactivity_timeout");
    expect(timedOut.summary).toContain("Partial findings before stall");

    const parentController = new AbortController();
    const abortTool = createDelegateSubagentTool({
      parentAgentId: "bot-main",
      model: TEST_MODEL,
      apiKey: "test-key",
      parentTools: [],
      streamFn: slowPartialStreamFn,
      idleInactivityMs: 5_000,
    });
    setTimeout(() => parentController.abort(), 35);

    const aborted = (await abortTool.execute(
      { role: "Aborted Researcher", task: "Abort mid-stream" },
      { abortSignal: parentController.signal },
    )) as DelegateSubagentResult;

    expect(aborted.status).toBe("interrupted");
    expect(aborted.exitReason).toBe("aborted");
    expect(aborted.summary).toContain("Partial findings before stall");
  });

  test("injects 80% wrap-up nudge and enforces maxIterations cap via beforeToolCall", async () => {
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

      // Keep requesting tool calls until blocked by maxIterations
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
    expect(res.summary).toBe("Final wrapped-up deliverable.");
  });

  test("truncates over-cap summaries using 75% head / 25% tail preserving conclusions", () => {
    const lines = [
      "HEAD_MARKER: Executive intro",
      ...Array.from(
        { length: 40 },
        (_, i) => `Middle detail line ${i} padding text`,
      ),
      "TAIL_CONCLUSION: Recommend €1,990/t DAP Rotterdam.",
    ].join("\n");

    const { text, truncated } = truncateHeadTail(lines, 240);
    expect(truncated).toBe(true);
    expect(text.length).toBeLessThanOrEqual(240);
    expect(text).toContain("HEAD_MARKER");
    expect(text).toContain("TAIL_CONCLUSION");
    expect(text).toContain("[… truncated …]");
  });

  test("validates output_schema with 1 bounded retry and preserves raw text on failure", async () => {
    let retryAttempt = 0;
    const retrySucceedsFn: StreamFn = () => {
      retryAttempt += 1;
      if (retryAttempt === 1) {
        return emitTextStream("not json yet");
      }
      return emitTextStream(JSON.stringify({ price: 1990, currency: "EUR" }));
    };

    const schema = {
      type: "object",
      required: ["price", "currency"],
      properties: {
        price: { type: "number" },
        currency: { type: "string" },
      },
    };

    const okTool = createDelegateSubagentTool({
      parentAgentId: "bot-main",
      model: TEST_MODEL,
      apiKey: "test-key",
      parentTools: [],
      streamFn: retrySucceedsFn,
    });

    const okRes = (await okTool.execute({
      role: "Schema Worker",
      task: "Return price JSON",
      output_schema: schema,
    })) as DelegateSubagentResult;

    expect(okRes.status).toBe("completed");
    expect(okRes.schemaValid).toBe(true);
    expect(okRes.apiCalls).toBe(2);

    const alwaysBadTool = createDelegateSubagentTool({
      parentAgentId: "bot-main",
      model: TEST_MODEL,
      apiKey: "test-key",
      parentTools: [],
      streamFn: () => emitTextStream("Still plain prose answer"),
    });

    const badRes = (await alwaysBadTool.execute({
      role: "Prose Worker",
      task: "Return price JSON",
      output_schema: schema,
    })) as DelegateSubagentResult;

    // Never discards raw text even when schema validation fails!
    expect(badRes.status).toBe("completed");
    expect(badRes.schemaValid).toBe(false);
    expect(badRes.schemaErrors?.length).toBeGreaterThan(0);
    expect(badRes.summary).toBe("Still plain prose answer");
  });

  test("sanitizes secrets in errors, enforces self-report guidance, and formats tool-rail label with role subject", async () => {
    const failTool = createDelegateSubagentTool({
      parentAgentId: "bot-main",
      model: TEST_MODEL,
      apiKey: "test-key",
      parentTools: [],
      streamFn: () => {
        throw new Error(
          "Provider failed with Authorization: Bearer sk-secret-token-999999999",
        );
      },
    });

    const failRes = (await failTool.execute({
      role: "Error Tester",
      task: "Trigger failure",
    })) as DelegateSubagentResult;

    expect(failRes.status).toBe("failed");
    expect(failRes.exitReason).toBe("error");
    expect(failRes.error).not.toContain("sk-secret-token-999999999");
    expect(failRes.error).toContain("[REDACTED]");

    expect(SUBAGENT_DELEGATION_GUIDANCE).toContain("self-reports");
    expect(readToolName(DELEGATE_SUBAGENT_TOOL, true).label).toBe("Delegating");
    expect(readToolName(DELEGATE_SUBAGENT_TOOL, false).label).toBe("Delegated");
    expect(
      ownToolSubject(DELEGATE_SUBAGENT_TOOL, { role: "Pricing Researcher" }),
    ).toBe("Pricing Researcher");
  });
});
