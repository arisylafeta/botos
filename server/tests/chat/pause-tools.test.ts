import { describe, expect, it } from "bun:test";
import { savedToolCall } from "../../src/approvals/wiring";
import { toAgUiMessages, toThreadMessages } from "../../src/chat/pause-tools";
import type { ChannelMessageRecord } from "../../src/chat/types";

describe("toAgUiMessages", () => {
  it("reconstructs assistant toolCalls and tool results for approval_resume", () => {
    const messages: ChannelMessageRecord[] = [
      {
        id: "u1",
        threadId: "t1",
        runId: "r1",
        seq: 1,
        role: "user",
        parts: [{ type: "text", text: "Deploy the release", state: "done" }],
        createdAt: new Date("2026-12-21T00:00:00Z"),
      },
      {
        id: "a1",
        threadId: "t1",
        runId: "r1",
        seq: 2,
        role: "assistant",
        parts: [
          { type: "text", text: "Checking first.", state: "done" },
          {
            type: "tool-askApproval",
            toolCallId: "tc-approve",
            state: "output-available",
            input: { title: "Deploy?", summary: "Ship v2 to prod." },
            output: { decision: "approved" },
          },
        ],
        createdAt: new Date("2026-12-21T00:00:01Z"),
      },
    ];

    const agui = toAgUiMessages(messages);
    expect(agui).toHaveLength(3);
    expect(agui[0]).toEqual({
      id: "u1",
      role: "user",
      content: "Deploy the release",
    });
    expect(agui[1]).toMatchObject({
      id: "a1",
      role: "assistant",
      content: "Checking first.",
      toolCalls: [
        {
          id: "tc-approve",
          type: "function",
          function: {
            name: "askApproval",
          },
        },
      ],
    });
    expect(agui[2]).toEqual({
      id: "a1:tc-approve:result",
      role: "tool",
      toolCallId: "tc-approve",
      content: JSON.stringify({ decision: "approved" }),
    });
  });

  it("omits tool result message while a pause tool is still input-available", () => {
    const messages: ChannelMessageRecord[] = [
      {
        id: "a2",
        threadId: "t1",
        runId: "r2",
        seq: 3,
        role: "assistant",
        parts: [
          {
            type: "tool-askChoice",
            toolCallId: "tc-choice",
            state: "input-available",
            input: { title: "Pick one", options: [{ id: "a", label: "A" }] },
          },
        ],
        createdAt: new Date("2026-12-21T00:00:02Z"),
      },
    ];

    const agui = toAgUiMessages(messages);
    expect(agui).toHaveLength(1);
    expect(agui[0]?.role).toBe("assistant");
  });
});

describe("toThreadMessages", () => {
  it("maps unanswered and answered tool calls for savedToolCall and preserves text for summaries/history", async () => {
    const messages: ChannelMessageRecord[] = [
      {
        id: "u1",
        threadId: "t1",
        runId: "r1",
        seq: 1,
        role: "user",
        parts: [
          { type: "text", text: "Click the submit button", state: "done" },
        ],
        createdAt: new Date("2026-12-21T00:00:00Z"),
      },
      {
        id: "a1",
        threadId: "t1",
        runId: "r1",
        seq: 2,
        role: "assistant",
        parts: [
          { type: "text", text: "Clicking submit now.", state: "done" },
          {
            type: "tool-computer_click",
            toolCallId: "tc-1",
            state: "input-available",
            input: { ref: "f2e7" },
          },
        ],
        createdAt: new Date("2026-12-21T00:00:01Z"),
      },
    ];

    const history = toThreadMessages(messages);
    expect(history.messages).toEqual([
      { id: "u1", role: "user", content: "Click the submit button" },
      {
        id: "a1",
        role: "assistant",
        content: "Clicking submit now.",
        toolCalls: [
          {
            id: "tc-1",
            name: "computer_click",
            args: JSON.stringify({ ref: "f2e7" }),
          },
        ],
      },
    ]);

    const unanswered = await savedToolCall(
      async () => history,
      {
        toolCallId: "tc-1",
        toolName: "computer_click",
        args: { ref: "f2e7" },
      },
      { attempts: 0 },
    );
    expect(unanswered).toEqual({ matches: true, answered: false });

    const answeredHistory = toThreadMessages([
      messages[0]!,
      {
        ...messages[1]!,
        parts: [
          {
            type: "tool-computer_click",
            toolCallId: "tc-1",
            state: "output-available",
            input: { ref: "f2e7" },
            output: { ok: true },
          },
        ],
      },
    ]);
    const answered = await savedToolCall(
      async () => answeredHistory,
      {
        toolCallId: "tc-1",
        toolName: "computer_click",
        args: { ref: "f2e7" },
      },
      { attempts: 0 },
    );
    expect(answered).toEqual({ matches: true, answered: true });
  });
});
