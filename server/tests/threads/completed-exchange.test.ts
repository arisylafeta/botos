import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { sanitizeSeededHistory } from "@openbot/toolkit/history-sanitize";
import {
  completedExchangeEvents,
  projectMessages,
  type StoredMessage,
} from "../../src/threads/messages";

/** A stored row as the runtime reads it back: `toolCalls` in AG-UI's function-call shape. */
function toAgUi(message: StoredMessage): Message {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    ...(message.toolCalls
      ? {
          toolCalls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function" as const,
            function: { name: call.name, arguments: call.args },
          })),
        }
      : {}),
    ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
  } as Message;
}

function idSequence(): () => string {
  let next = 0;
  return () => `id-${++next}`;
}

const TABLE_ARGS = JSON.stringify({
  title: "Q3 pipeline",
  columns: [{ key: "deal", label: "Deal" }],
  rows: [{ deal: "Acme" }],
});

describe("appendCompletedExchange events with tool calls", () => {
  test("project to assistant(toolCalls) -> tool(result) -> assistant(text) that survives sanitizeSeededHistory", () => {
    const existing: StoredMessage[] = [
      {
        id: "earlier-user",
        role: "user",
        content: "Hi",
        activityType: null,
        toolCalls: null,
        toolCallId: null,
        position: 0,
      },
      {
        id: "earlier-assistant",
        role: "assistant",
        content: "Hello!",
        activityType: null,
        toolCalls: null,
        toolCallId: null,
        position: 1,
      },
    ];
    const events = completedExchangeEvents({
      threadId: "thread-1",
      runId: "run-1",
      userText: "Show me the pipeline as a table and the headline numbers",
      assistantText: "Here's the pipeline and the headline numbers.",
      toolCalls: [
        {
          toolCallId: "call-table",
          toolCallName: "showTable",
          argsJson: TABLE_ARGS,
          result: "The sortable table is saved in this conversation.",
        },
        {
          toolCallId: "call-metrics",
          toolCallName: "showMetrics",
          argsJson: '{"metrics":[]}',
          result: "The figures are saved in this conversation.",
        },
      ],
      newId: idSequence(),
    });

    // Every tool event lands before the assistant's text starts.
    const types = events.map((event) => event.type);
    expect(types.lastIndexOf("TOOL_CALL_RESULT")).toBeLessThan(
      types.indexOf("TEXT_MESSAGE_START"),
    );

    const projected = projectMessages(existing, events);
    expect(projected.replace).toBe(false);
    const rows = projected.messages;
    expect(rows.map((row) => row.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "tool",
      "tool",
      "assistant",
    ]);
    const [, , user, calls, tableResult, metricsResult, text] = rows;
    expect(user?.content).toBe(
      "Show me the pipeline as a table and the headline numbers",
    );
    expect(calls?.toolCalls).toEqual([
      { id: "call-table", name: "showTable", args: TABLE_ARGS },
      { id: "call-metrics", name: "showMetrics", args: '{"metrics":[]}' },
    ]);
    // The tool-call message is its own row, not the text message's.
    expect(calls?.id).not.toBe(text?.id);
    expect(tableResult?.toolCallId).toBe("call-table");
    expect(tableResult?.content).toBe(
      "The sortable table is saved in this conversation.",
    );
    expect(metricsResult?.toolCallId).toBe("call-metrics");
    expect(text?.content).toBe("Here's the pipeline and the headline numbers.");
    expect(text?.toolCalls).toBeNull();

    // The next turn seeds this history, plus a new user message: nothing is dropped or rewritten.
    const history = [
      ...rows.map(toAgUi),
      { id: "next-user", role: "user", content: "Thanks" } as Message,
    ];
    const sanitized = sanitizeSeededHistory(history);
    expect(sanitized).toEqual(history);
    for (const [index, message] of sanitized.entries()) {
      expect(message).toBe(history[index] as Message);
    }
  });

  test("without tool calls, the exchange is the same text-only user -> assistant pair", () => {
    const events = completedExchangeEvents({
      threadId: "thread-1",
      runId: "run-1",
      userText: "What's on today?",
      assistantText: "Two meetings.",
      newId: idSequence(),
    });
    expect(events.map((event) => event.type)).toEqual([
      "RUN_STARTED",
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
      "TEXT_MESSAGE_END",
      "RUN_FINISHED",
    ]);
    const rows = projectMessages([], events).messages;
    expect(rows.map((row) => [row.role, row.content])).toEqual([
      ["user", "What's on today?"],
      ["assistant", "Two meetings."],
    ]);
  });

  test("a call with no id is skipped rather than stored unanswerable", () => {
    const events = completedExchangeEvents({
      threadId: "thread-1",
      runId: "run-1",
      userText: "Chart it",
      assistantText: "Done.",
      toolCalls: [
        {
          toolCallId: "",
          toolCallName: "showBarChart",
          argsJson: "{}",
          result: "saved",
        },
      ],
      newId: idSequence(),
    });
    expect(events.some((event) => event.type === "TOOL_CALL_START")).toBe(
      false,
    );
  });
});
