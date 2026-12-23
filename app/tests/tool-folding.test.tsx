import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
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

test("background calls and commands fold; questions, cards, sent files and refusals stay inline", () => {
  expect(isFoldableToolPart(tool("web_search", "output-available"))).toBe(true);
  expect(isFoldableToolPart(tool("web_fetch", "input-available"))).toBe(true);
  expect(
    isFoldableToolPart(tool("mcp__slack__search", "output-available")),
  ).toBe(true);
  for (const name of [
    "computer_run_command",
    "host_run_command",
    "run_command",
    "bash",
    "execute_command",
  ]) {
    expect(isFoldableToolPart(tool(name, "output-available"))).toBe(true);
  }
  for (const name of [
    "askApproval",
    "askChoice",
    "askForm",
    "computer_request_secret",
    "showTable",
    "generateSandboxedUi",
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
  expect(
    summarizeToolRun([
      tool("computer_run_command", "output-available", {
        command: "cd /workspace/computers/agent_25053d10 && bun test",
      }),
      tool("computer_run_command", "output-available", {
        command: "cd /workspace/computers/agent_25053d10 && git status",
      }),
    ]),
  ).toBe("Ran tests · Checked git status");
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
      reply([
        tool("computer_run_command", "input-available", {
          command: "cd /workspace/computers/agent_25053d10-1234 && bun test",
        }),
      ]),
      true,
    ),
  ).toBe("Running tests");
  expect(
    deriveLiveWorkingLabel(
      reply([
        tool("computer_run_command", "input-available", {
          command: "cd /workspace/computers/agent_25053d10-1234 && git status",
        }),
      ]),
      true,
    ),
  ).toBe("Checking git status");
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
  const runs = view.container.querySelectorAll('[data-slot="tool-run"]');
  expect(runs).toHaveLength(1);
  expect(runs[0]?.querySelector("button")?.textContent).toContain(" · ");
});

test("command calls fold into the regular tool rail and turn only failed/stopped command lines red", () => {
  const view = render(
    <MessageList
      {...listProps}
      messages={reply([
        tool("web_search", "output-available", { query: "supabots" }, "ok"),
        tool(
          "computer_run_command",
          "output-available",
          { command: "echo hi" },
          { stdout: "hi\n", exitCode: 0, timedOut: false },
        ),
        tool(
          "computer_run_command",
          "output-available",
          { command: "sleep 999" },
          { stdout: "", exitCode: 124, timedOut: true },
        ),
        { type: "text", text: "Done." },
      ])}
    />,
  );
  // All three fold into one single ToolRunDisclosure rail; no giant inline terminal boxes.
  const runs = view.container.querySelectorAll('[data-slot="tool-run"]');
  expect(runs).toHaveLength(1);
  const trigger = runs[0]?.querySelector("button");
  expect(trigger?.textContent).toContain("1 failed");
  expect(view.container.textContent).not.toContain("Stopped: too long");

  // Open the tool rail and inspect the individual tool lines.
  if (trigger) fireEvent.click(trigger);
  const lines = runs[0]?.querySelectorAll("details.tool-line");
  expect(lines).toHaveLength(3);
  // Search and succeeded command are calm (not red).
  expect(lines?.[0]?.getAttribute("data-failed")).toBeNull();
  expect(lines?.[1]?.getAttribute("data-failed")).toBeNull();
  expect(lines?.[1]?.querySelector("summary .text-destructive")).toBeNull();
  // Stopped/timed-out command line turns red on its icon and label.
  expect(lines?.[2]?.getAttribute("data-failed")).toBe("true");
  expect(lines?.[2]?.querySelector("summary .text-destructive")).toBeTruthy();
  expect(lines?.[2]?.querySelector("summary")?.textContent).toContain(
    "Ran command",
  );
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
