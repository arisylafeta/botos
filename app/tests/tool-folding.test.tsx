import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import {
  deriveLiveWorkingLabel,
  MessageList,
} from "@/components/chat/message-list";
import {
  describeToolActivity,
  isFoldableToolPart,
  summarizeToolRun,
  type ToolPartLike,
} from "@/components/chat/tool-part-renderer";
import type { BotChatMessage } from "@/lib/chat/types";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function tool(
  name: string,
  state: ToolPartLike["state"],
  input: Record<string, unknown> = {},
  output?: unknown,
): ToolPartLike {
  return {
    type: `tool-${name}`,
    toolCallId: `${name}-${Math.random()}`,
    state,
    input,
    output,
  };
}

function reply(parts: unknown[]): BotChatMessage[] {
  return [
    { id: "u1", role: "user", parts: [{ type: "text", text: "Bitcoin?" }] },
    { id: "a1", role: "assistant", parts } as BotChatMessage,
  ];
}

test("background calls fold; questions, cards, terminals and refusals stay inline", () => {
  expect(isFoldableToolPart(tool("web_search", "output-available"))).toBe(true);
  expect(isFoldableToolPart(tool("web_fetch", "input-available"))).toBe(true);
  expect(
    isFoldableToolPart(tool("mcp__slack__search", "output-available")),
  ).toBe(true);
  for (const name of [
    "askApproval",
    "askChoice",
    "askForm",
    "computer_request_secret",
    "showTable",
    "generateSandboxedUi",
    "computer_run_command",
    "computer_send_file",
  ]) {
    expect(isFoldableToolPart(tool(name, "output-available"))).toBe(false);
  }
  expect(
    isFoldableToolPart(
      tool("web_search", "output-available", {}, "[not shown] No"),
    ),
  ).toBe(false);
});

test("a tool's activity reads as one short line with its detail", () => {
  const line = describeToolActivity(
    tool("web_search", "input-available", { query: "Bitcoin price today" }),
    true,
  );
  expect(line.endsWith(" · Bitcoin price today")).toBe(true);
  expect(
    describeToolActivity(
      tool("web_fetch", "input-available", {
        url: "https://www.coindesk.com/price",
      }),
      true,
    ),
  ).toContain("coindesk.com");
  const many = [1, 2, 3, 4].map((i) =>
    tool(`mcp__app${i}__do_thing${i}`, "output-available"),
  );
  expect(summarizeToolRun(many)).toBe("Used 4 tools");
});

test("the working label follows the newest part of the streaming reply", () => {
  expect(deriveLiveWorkingLabel([], false)).toBeNull();
  expect(deriveLiveWorkingLabel(reply([]).slice(0, 1), true)).toBe("Thinking");
  expect(
    deriveLiveWorkingLabel(
      reply([
        tool("web_search", "input-available", { query: "Bitcoin price today" }),
      ]),
      true,
    ),
  ).toContain("Bitcoin price today");
  expect(
    deriveLiveWorkingLabel(
      reply([{ type: "reasoning", text: "hmm", state: "streaming" }]),
      true,
    ),
  ).toBe("Thinking");
});

const listProps = { botName: "Bot", botSeed: "bot", isStreaming: false };

test("a finished reply collapses its run of tool calls into one disclosure", () => {
  const view = render(
    <MessageList
      {...listProps}
      messages={reply([
        { type: "step-start" },
        tool("web_search", "output-available", { query: "a" }),
        { type: "step-start" },
        tool("web_fetch", "output-available", { url: "https://a.com" }),
        tool("web_search", "output-available", { query: "b" }),
        { type: "text", text: "Bitcoin is up." },
      ])}
    />,
  );
  const details = view.container.querySelectorAll('[data-slot="tool-run"]');
  expect(details).toHaveLength(1);
  expect(details[0]?.querySelector("summary")?.textContent).toContain(" · ");
});

test("while streaming, the run under way is not drawn in the transcript", () => {
  const view = render(
    <MessageList
      {...listProps}
      isStreaming
      messages={reply([
        tool("web_search", "output-available", { query: "a" }),
        { type: "text", text: "Looking further." },
        tool("web_fetch", "input-available", { url: "https://a.com" }),
      ])}
    />,
  );
  // The earlier run is finished and folds; the live one is left to the working bar.
  expect(
    view.container.querySelectorAll('[data-slot="tool-run"]'),
  ).toHaveLength(1);
  expect(
    view.container.querySelector('[data-slot="bot-working-strip"]'),
  ).toBeNull();
});
