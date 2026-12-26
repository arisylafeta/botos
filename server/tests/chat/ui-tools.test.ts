import { describe, expect, test } from "bun:test";
import { NOT_SHOWN } from "@openbot/shared/component-markers";
import {
  AgUiAbstractAgent as AbstractAgent,
  type AgUiBaseEvent as BaseEvent,
  AgUiEventType as EventType,
  type AgUiRunInput as RunAgentInput,
} from "@openbot/toolkit/turn";
import {
  type HeadlessTool,
  HeadlessToolsMiddleware,
} from "../../src/chat/headless-tools";
import { createGenerateSandboxedUiTool } from "../../src/chat/sandboxed-ui-tool";
import { TestObservable as Observable } from "../support/stream";

class ScriptedToolAgent extends AbstractAgent {
  readonly seenTools: string[][] = [];
  private step = 0;

  run(input: RunAgentInput): Observable<BaseEvent> {
    this.seenTools.push(input.tools.map((t) => t.name));
    const currentStep = this.step;
    this.step += 1;

    return new Observable<BaseEvent>((subscriber) => {
      const emit = (event: BaseEvent) => subscriber.next?.(event);
      emit({
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      });

      if (currentStep === 0) {
        emit({
          type: EventType.TOOL_CALL_START,
          toolCallId: "call-table",
          toolCallName: "showTable",
        });
        emit({
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: "call-table",
          delta: JSON.stringify({
            title: "Revenue",
            columns: ["Quarter", "Total"],
            rows: [["Q1", 100]],
          }),
        });
        emit({
          type: EventType.TOOL_CALL_END,
          toolCallId: "call-table",
        });

        emit({
          type: EventType.TOOL_CALL_START,
          toolCallId: "call-ui",
          toolCallName: "generateSandboxedUi",
        });
        emit({
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: "call-ui",
          delta: JSON.stringify({
            title: "Counter widget",
            html: "<div id='counter'>0</div>",
            css: "#counter { font-weight: 600; }",
            jsFunctions: "window.inc = () => {};",
            initialHeight: 160,
          }),
        });
        emit({
          type: EventType.TOOL_CALL_END,
          toolCallId: "call-ui",
        });
      } else {
        emit({
          type: EventType.TEXT_MESSAGE_START,
          messageId: "msg-final",
          role: "assistant",
        });
        emit({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "msg-final",
          delta: "Rendered both components.",
        });
        emit({
          type: EventType.TEXT_MESSAGE_END,
          messageId: "msg-final",
        });
      }

      emit({
        type: EventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
      });
      subscriber.complete?.();
    });
  }
}

describe("generateSandboxedUi tool and HeadlessToolsMiddleware execution", () => {
  test("validates input, enforces 64 KB cap, and confirms rendering", async () => {
    const tool = createGenerateSandboxedUiTool();
    const ctx = {
      toolCallId: "tc-1",
      signal: new AbortController().signal,
    };

    expect(
      await tool.execute(
        {
          html: "<p>Hello</p>",
          css: "p { color: red; }",
          jsFunctions: "console.log('ok');",
          initialHeight: 120,
          title: "Greeting",
        },
        ctx,
      ),
    ).toBe("The interactive UI widget is rendered in chat.");

    const invalid = await tool.execute({ title: "Missing html" }, ctx);
    expect(String(invalid)).toContain(NOT_SHOWN);

    const oversized = await tool.execute(
      { html: "x".repeat(64 * 1024 + 1) },
      ctx,
    );
    expect(String(oversized)).toContain("64 KB");
  });

  test("AbstractAgent.runAgent executes showTable and generateSandboxedUi via HeadlessToolsMiddleware in a single pass", async () => {
    const executed: string[] = [];
    const showTable: HeadlessTool = {
      definition: {
        name: "showTable",
        description: "Show a sortable table.",
        parameters: { type: "object", properties: {} },
      },
      component: true,
      async execute() {
        executed.push("showTable");
        return "Table saved in conversation.";
      },
    };
    const sandboxedUi = createGenerateSandboxedUiTool();
    const wrappedSandboxedUi: HeadlessTool = {
      ...sandboxedUi,
      async execute(args, ctx) {
        executed.push("generateSandboxedUi");
        return sandboxedUi.execute(args, ctx);
      },
    };

    const agent = new ScriptedToolAgent({
      agentId: "bot-1",
      threadId: "thread-1",
    });
    agent.use(
      new HeadlessToolsMiddleware([showTable, wrappedSandboxedUi], {
        kind: "person",
      }),
    );
    agent.setMessages([{ id: "u-1", role: "user", content: "Draw both" }]);

    const events: BaseEvent[] = [];
    await agent.runAgent(
      {
        runId: "run-1",
        tools: [showTable.definition, wrappedSandboxedUi.definition],
        context: [],
        forwardedProps: {},
      },
      {
        onEvent({ event }) {
          events.push(event);
        },
      },
    );

    expect(agent.seenTools[0]).toContain("showTable");
    expect(agent.seenTools[0]).toContain("generateSandboxedUi");
    expect(executed).toEqual(["showTable", "generateSandboxedUi"]);

    const types = events.map((e) => e.type);
    const tableResultIdx = events.findIndex(
      (e) =>
        e.type === EventType.TOOL_CALL_RESULT &&
        "toolCallId" in e &&
        e.toolCallId === "call-table",
    );
    const uiResultIdx = events.findIndex(
      (e) =>
        e.type === EventType.TOOL_CALL_RESULT &&
        "toolCallId" in e &&
        e.toolCallId === "call-ui",
    );
    const textIdx = types.indexOf(EventType.TEXT_MESSAGE_CONTENT);

    expect(tableResultIdx).toBeGreaterThanOrEqual(0);
    expect(uiResultIdx).toBeGreaterThanOrEqual(0);
    expect(textIdx).toBeGreaterThan(tableResultIdx);
    expect(textIdx).toBeGreaterThan(uiResultIdx);
    expect(
      events[uiResultIdx] && "content" in events[uiResultIdx]
        ? events[uiResultIdx].content
        : "",
    ).toBe("The interactive UI widget is rendered in chat.");
  });
});
