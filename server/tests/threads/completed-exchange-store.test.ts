import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { CopilotKitIntelligence } from "@copilotkit/runtime/v2";
import { sanitizeSeededHistory } from "@openbot/toolkit/history-sanitize";
import { boot } from "./harness";

let lite: Awaited<ReturnType<typeof boot>>;
let client: CopilotKitIntelligence;

beforeAll(async () => {
  lite = await boot("exchange");
  client = new CopilotKitIntelligence({
    apiUrl: lite.url,
    wsUrl: lite.wsUrl,
    apiKey: lite.apiKey,
  });
});

afterAll(async () => {
  await lite?.close();
});

test("a voice exchange with gallery calls reads back as call -> result -> text and seeds the next turn intact", async () => {
  const threadId = `voice-${crypto.randomUUID()}`;
  const args = JSON.stringify({
    title: "Pipeline",
    columns: [{ key: "deal", label: "Deal" }],
    rows: [{ deal: "Acme" }],
  });
  await lite.store.appendCompletedExchange({
    threadId,
    userId: "user-1",
    agentId: "bot-1",
    userText: "Show me the pipeline",
    assistantText: "Here's the pipeline.",
    toolCalls: [
      {
        toolCallId: "call-table",
        toolCallName: "showTable",
        argsJson: args,
        result: "The sortable table is saved in this conversation.",
      },
    ],
  });

  const read = await client.getThreadMessages({ threadId, userId: "user-1" });
  const messages = read.messages as Message[];
  expect(messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "tool",
    "assistant",
  ]);
  const [, calls, result, text] = messages as Array<
    Message & {
      toolCalls?: Array<{ id: string; function?: { name: string } }>;
      toolCallId?: string;
    }
  >;
  expect(calls?.toolCalls?.map((call) => call.id)).toEqual(["call-table"]);
  expect(JSON.stringify(calls?.toolCalls)).toContain("showTable");
  expect(result?.toolCallId).toBe("call-table");
  expect(text?.content).toBe("Here's the pipeline.");

  const next = [
    ...messages,
    { id: "next-user", role: "user", content: "Thanks" } as Message,
  ];
  expect(sanitizeSeededHistory(next)).toEqual(next);
});
