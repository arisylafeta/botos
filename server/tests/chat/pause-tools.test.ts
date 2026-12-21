import { describe, expect, it } from "bun:test";
import { toAgUiMessages } from "../../src/chat/pause-tools";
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
