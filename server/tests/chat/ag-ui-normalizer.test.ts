import { describe, expect, test } from "bun:test";
import {
  ALLOWED_BUILTIN_DOCK_CUSTOM_EVENTS,
  createAgUiEventNormalizer,
} from "../../src/chat/ag-ui-normalizer";
import type { ChatStreamChunk } from "../../src/chat/types";

describe("createAgUiEventNormalizer", () => {
  test("normalizes reasoning, tool calls/args/results, text, and finish chunks", () => {
    const normalizer = createAgUiEventNormalizer();
    const events = [
      { type: "RUN_STARTED", runId: "run-1" },
      { type: "REASONING_MESSAGE_CONTENT", messageId: "rs-1", delta: "plan" },
      { type: "TOOL_CALL_START", toolCallId: "tc-1", toolCallName: "lookup" },
      { type: "TOOL_CALL_ARGS", toolCallId: "tc-1", delta: '{"q":"bo' },
      { type: "TOOL_CALL_ARGS", toolCallId: "tc-1", delta: 'tos"}' },
      { type: "TOOL_CALL_END", toolCallId: "tc-1" },
      { type: "TOOL_CALL_RESULT", toolCallId: "tc-1", content: '{"ok":true}' },
      { type: "TEXT_MESSAGE_START", messageId: "m-1" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m-1", delta: "Done." },
      { type: "TEXT_MESSAGE_END", messageId: "m-1" },
      { type: "RUN_FINISHED" },
    ];

    const chunks: ChatStreamChunk[] = events.flatMap((event) =>
      normalizer.push(event),
    );

    expect(chunks.some((c) => c.type === "start")).toBe(true);
    expect(chunks.find((c) => c.type === "reasoning-delta")).toMatchObject({
      type: "reasoning-delta",
      id: "rs-1",
      delta: "plan",
    });
    expect(chunks.find((c) => c.type === "tool-input-available")).toMatchObject(
      {
        type: "tool-input-available",
        toolCallId: "tc-1",
        toolName: "lookup",
        input: { q: "botos" },
      },
    );
    expect(
      chunks.find((c) => c.type === "tool-output-available"),
    ).toMatchObject({
      type: "tool-output-available",
      toolCallId: "tc-1",
      output: { ok: true },
    });
    expect(chunks.find((c) => c.type === "text-delta")).toMatchObject({
      type: "text-delta",
      id: "m-1",
      delta: "Done.",
    });
    expect(chunks.at(-1)).toMatchObject({
      type: "finish",
      finishReason: "stop",
    });
  });

  test("maps RUN_ERROR events to AI SDK error chunks", () => {
    const normalizer = createAgUiEventNormalizer();
    expect(normalizer.push({ type: "RUN_ERROR", message: "boom" })).toEqual([
      { type: "error", errorText: "boom" },
    ]);
    expect(normalizer.push({ type: "RUN_ERROR" })).toEqual([
      { type: "error", errorText: "Agent run failed." },
    ]);
  });

  test("forwards only allowlisted built-in dock CUSTOM events when opted in", () => {
    const restricted = createAgUiEventNormalizer();
    expect(
      restricted.push({
        type: "CUSTOM",
        name: "todos.updated",
        value: { todos: [] },
      }),
    ).toEqual([]);

    const builtIn = createAgUiEventNormalizer({
      allowBuiltInDockEvents: true,
    });
    for (const name of ALLOWED_BUILTIN_DOCK_CUSTOM_EVENTS) {
      expect(
        builtIn.push({ type: "CUSTOM", name, value: { ok: true } }),
      ).toEqual([
        {
          type: `data-${name}`,
          data: { ok: true },
          transient: true,
        },
      ]);
    }

    expect(
      builtIn.push({
        type: "CUSTOM",
        name: "openbot.headless.request",
        value: { secret: true },
      }),
    ).toEqual([]);
  });
});
