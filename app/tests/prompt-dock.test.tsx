import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type {
  GoalControlAction,
  GoalSnapshot,
  SubagentDockItem,
  TodoItem,
} from "@openbot/shared/bot-dock";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { goalStatus } from "@/components/channels/prompt-dock/goal-card";
import { PromptDock } from "@/components/channels/prompt-dock/prompt-dock";
import { SubagentGroup } from "@/components/channels/prompt-dock/subagent-group";
import { splitTodo } from "@/components/channels/prompt-dock/todo-panel";
import { stepDetails } from "@/components/channels/tool-activity";
import {
  markNonTerminalSubagentsInterrupted,
  parseBotDockDataPart,
  parseSlashGoalCommand,
} from "@/lib/bot-dock/use-bot-dock";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const NOW = new Date().toISOString();

function makeGoal(overrides: Partial<GoalSnapshot> = {}): GoalSnapshot {
  return {
    id: "goal-1",
    botId: "bot-1",
    title: "Ship Action Board v1",
    status: "active",
    turns_used: 2,
    max_turns: 15,
    contract: {
      outcome: "All tests pass and staging is green",
      verification: "Run bun test and curl /health",
      constraints: "Zero downtime",
      boundaries: "",
      stop_when: "",
    },
    subgoals: ["Verify dark & light modes"],
    gates: [],
    last_verdict: "continue",
    last_reason: "2 of 3 slices complete",
    wait_barrier: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("PromptDock (denchclaw-private port)", () => {
  it("renders GoalCard status phrases, exposes full accessible disclosure name, and fires pause/clear controls", async () => {
    const calls: Array<{ action: GoalControlAction; args?: unknown }> = [];
    const goal = makeGoal();

    expect(goalStatus(goal).label).toBe("3/15");
    expect(goalStatus(makeGoal({ status: "done", turns_used: 4 })).label).toBe(
      "Done",
    );
    expect(
      goalStatus(makeGoal({ status: "paused", last_verdict: "blocked" })).label,
    ).toBe("Blocked");

    const view = render(
      <PromptDock
        busy
        goal={goal}
        onGoalControl={async (action, args) => {
          calls.push({ action, args });
        }}
        todos={[]}
      />,
    );

    expect(view.getByText("3/15")).toBeTruthy();
    expect(view.getAllByText("Ship Action Board v1").length).toBeGreaterThan(0);

    // M12: Disclosure button should announce full status, not bare "Goal"
    const toggle = view.getByRole("button", {
      name: /Goal.*3\/15.*Ship Action Board v1/i,
    });
    fireEvent.click(toggle);
    expect(view.getByText("All tests pass and staging is green")).toBeTruthy();
    expect(view.getByText("Verify dark & light modes")).toBeTruthy();

    // M12: Remove button stays visible on touch devices (hover:none)
    const removeBtn = view.getByRole("button", {
      name: "Remove: Verify dark & light modes",
    });
    expect(removeBtn.className).toContain("[@media(hover:none)]:opacity-100");

    // M12: New requirement input uses liquid-field styling
    fireEvent.click(view.getByRole("button", { name: "Add requirement" }));
    const reqInput = view.getByLabelText("New requirement");
    expect(reqInput.className).toContain("liquid-field");

    fireEvent.click(view.getByRole("button", { name: "Pause goal" }));
    await settleReactWork();
    expect(calls[0]?.action).toBe("goal.pause");

    fireEvent.click(view.getByRole("button", { name: "Clear goal" }));
    await settleReactWork();
    expect(calls[1]?.action).toBe("goal.clear");
  });

  it("renders TodoPanel with segmented progress, accessible header name, splitTodo details, cycle-safe nesting, and Hide done", () => {
    expect(splitTodo("Audit API: Check all routes")).toEqual({
      title: "Audit API",
      detail: "Check all routes",
    });

    const todos: TodoItem[] = [
      {
        id: "t1",
        content: "Schema migration: Create table",
        status: "completed",
      },
      {
        id: "t2",
        content: "Build UI: Port PromptDock components",
        status: "in_progress",
      },
      { id: "t3", content: "Cyclic child", status: "pending", parent: "t4" },
      { id: "t4", content: "Cyclic parent", status: "pending", parent: "t3" },
    ];

    const view = render(
      <PromptDock goal={null} onGoalControl={async () => {}} todos={todos} />,
    );

    // M12: Todos header button exposes count to screen readers (collapsed by default, click to expand)
    const todosToggle = view.getByRole("button", { name: /Todos.*1\/4/i });
    expect(todosToggle).toBeTruthy();
    fireEvent.click(todosToggle);
    // Expanded: in_progress detail is auto-open
    expect(view.getByText("Port PromptDock components")).toBeTruthy();
    // Cyclic parents still render safely without infinite recursion
    expect(view.getAllByText("Cyclic child").length).toBeGreaterThan(0);
    expect(view.getAllByText("Cyclic parent").length).toBeGreaterThan(0);

    fireEvent.click(view.getByRole("button", { name: "Hide done" }));
    expect(view.queryByText("Schema migration")).toBeNull();
    expect(view.getByRole("button", { name: "Show done (1)" })).toBeTruthy();
  });

  it("renders SubagentGroup running/done counts and expands View output", () => {
    const subagents: SubagentDockItem[] = [
      {
        id: "sub-1",
        toolCallId: "tc-1",
        parentId: null,
        depth: 1,
        role: "Pricing Researcher",
        mode: "research",
        goal: "Check EU LFP spot rates",
        taskIndex: 0,
        taskCount: 2,
        status: "running",
        startedAt: Date.now() - 5_000,
        updatedAt: Date.now(),
        toolCount: 2,
        filesRead: [],
        filesWritten: [],
        currentTool: "web_search",
        activity: [
          { at: Date.now(), kind: "tool", text: "Searching LFP prices" },
        ],
        outputTail: [],
      },
      {
        id: "sub-2",
        toolCallId: "tc-2",
        parentId: null,
        depth: 1,
        role: "Compliance Reviewer",
        mode: "research",
        goal: "Check EU 2023/1542",
        taskIndex: 1,
        taskCount: 2,
        status: "completed",
        startedAt: Date.now() - 12_000,
        updatedAt: Date.now() - 2_000,
        durationSeconds: 10,
        toolCount: 3,
        inputTokens: 1200,
        outputTokens: 400,
        filesRead: [],
        filesWritten: [],
        activity: [],
        outputTail: [
          { tool: "web_search", preview: "EU Reg ok", is_error: false },
        ],
        summary: "Passport QR deadline is Feb 18, 2027.",
      },
    ];

    const view = render(<SubagentGroup inline items={subagents} />);

    expect(view.getByText("Working with 1 subagent · 1 done")).toBeTruthy();
    expect(view.getByText("3 tools · 1.6k tokens")).toBeTruthy();

    const viewOutputBtn = view.getByRole("button", { name: "View output" });
    fireEvent.click(viewOutputBtn);
    expect(view.getByLabelText("Subagent output").textContent).toContain(
      "Passport QR deadline is Feb 18, 2027.",
    );
  });

  it("M4: validates transient data-* parts with Zod and safely ignores malformed payloads", () => {
    expect(
      parseBotDockDataPart({
        type: "data-subagent.progress",
        data: { id: "sub-1", toolCallId: "tc-1" }, // missing required role/mode/goal/status/timestamps
      }),
    ).toBeNull();

    expect(
      parseBotDockDataPart({
        type: "data-todos.updated",
        data: { botId: "bot-1", revision: -5, todos: "not-an-array" },
      }),
    ).toBeNull();

    expect(
      parseBotDockDataPart({
        type: "data-goal.updated",
        data: { botId: "bot-1", goal: { id: "bad-goal" } },
      }),
    ).toBeNull();

    const validSubagent = parseBotDockDataPart({
      type: "data-subagent.start",
      data: {
        id: "sub-1",
        toolCallId: "tc-1",
        role: "Researcher",
        mode: "research",
        goal: "Check docs",
        status: "running",
        startedAt: 1000,
        updatedAt: 1000,
      },
    });
    expect(validSubagent?.kind).toBe("subagent");
    if (validSubagent?.kind === "subagent") {
      expect(validSubagent.item.activity).toEqual([]);
      expect(validSubagent.item.outputTail).toEqual([]);
    }
  });

  it("M9: unwraps double-encoded run_subagent results and extracts handedBack.said / reason", () => {
    const doubleEncodedSaid = JSON.stringify(
      JSON.stringify({
        handedBack: {
          said: "Needs your approval to send the email.",
          reason: "approval_required",
        },
      }),
    );
    const details1 = stepDetails({
      kind: "tool",
      id: "step-1",
      toolCall: {
        id: "tc-1",
        type: "function",
        function: {
          name: "run_subagent",
          arguments: JSON.stringify({ task: "Draft reply" }),
        },
      },
      result: doubleEncodedSaid,
    });
    expect(details1.output).toBe("Needs your approval to send the email.");
    expect(details1.failed).toBe(false);

    const details2 = stepDetails({
      kind: "tool",
      id: "step-2",
      toolCall: {
        id: "tc-2",
        type: "function",
        function: {
          name: "run_subagent",
          arguments: JSON.stringify({ task: "Check billing" }),
        },
      },
      result: JSON.stringify({
        handedBack: { reason: "Approval required before payment" },
      }),
    });
    expect(details2.output).toBe("Approval required before payment");
  });

  it("M10: marks non-terminal subagents interrupted on stream end and surfaces PromptDock error alerts", () => {
    const items: SubagentDockItem[] = [
      {
        id: "s1",
        toolCallId: "tc-1",
        parentId: null,
        depth: 1,
        role: "Worker",
        mode: "worker",
        goal: "Patch files",
        taskIndex: 0,
        taskCount: 2,
        status: "running",
        startedAt: 1000,
        updatedAt: 1000,
        filesRead: [],
        filesWritten: [],
        activity: [],
        outputTail: [],
      },
      {
        id: "s2",
        toolCallId: "tc-2",
        parentId: null,
        depth: 1,
        role: "Reader",
        mode: "research",
        goal: "Read logs",
        taskIndex: 1,
        taskCount: 2,
        status: "completed",
        startedAt: 1000,
        updatedAt: 2000,
        filesRead: [],
        filesWritten: [],
        activity: [],
        outputTail: [],
      },
    ];
    const next = markNonTerminalSubagentsInterrupted(items, 5000);
    expect(next[0]?.status).toBe("interrupted");
    expect(next[0]?.updatedAt).toBe(5000);
    expect(next[1]?.status).toBe("completed");
    expect(next[1]?.updatedAt).toBe(2000);

    const view = render(
      <PromptDock
        error="Goal title must be at most 240 characters."
        goal={null}
        todos={[]}
      />,
    );
    expect(view.getByRole("alert").textContent).toContain(
      "Goal title must be at most 240 characters.",
    );
  });

  it("M11: parses /goal pause|resume|clear|unwait and rejects >240-char titles", () => {
    expect(parseSlashGoalCommand("/goal pause")).toEqual({
      matched: true,
      kind: "control",
      action: "goal.pause",
    });
    expect(parseSlashGoalCommand("/goal RESUME")).toEqual({
      matched: true,
      kind: "control",
      action: "goal.resume",
    });
    expect(parseSlashGoalCommand("/goal clear")).toEqual({
      matched: true,
      kind: "control",
      action: "goal.clear",
    });
    expect(parseSlashGoalCommand("/goal unwait")).toEqual({
      matched: true,
      kind: "control",
      action: "goal.unwait",
    });
    expect(parseSlashGoalCommand("/goal Ship v2 cleanly")).toEqual({
      matched: true,
      kind: "create",
      title: "Ship v2 cleanly",
    });
    expect(parseSlashGoalCommand("/goals are cool")).toEqual({
      matched: false,
    });
    expect(parseSlashGoalCommand("/goal")).toEqual({
      matched: true,
      kind: "error",
      message: "Usage: /goal <title> or /goal pause|resume|clear|unwait",
    });
    const tooLong = parseSlashGoalCommand(`/goal ${"x".repeat(241)}`);
    expect(tooLong.matched).toBe(true);
    if (tooLong.matched) {
      expect(tooLong.kind).toBe("error");
    }
  });

  it("M5: SubagentGroup counts failed and interrupted separately with destructive styling and unconditional role=status", () => {
    const subagents: SubagentDockItem[] = [
      {
        id: "sub-ok",
        toolCallId: "tc-ok",
        parentId: null,
        depth: 1,
        role: "Researcher",
        mode: "research",
        goal: "Check docs",
        taskIndex: 0,
        taskCount: 3,
        status: "completed",
        startedAt: Date.now() - 3_000,
        updatedAt: Date.now() - 1_000,
        toolCount: 1,
        filesRead: [],
        filesWritten: [],
        activity: [],
        outputTail: [],
      },
      {
        id: "sub-fail",
        toolCallId: "tc-fail",
        parentId: null,
        depth: 1,
        role: "Fetcher",
        mode: "research",
        goal: "Fetch API",
        taskIndex: 1,
        taskCount: 3,
        status: "failed",
        startedAt: Date.now() - 3_000,
        updatedAt: Date.now() - 1_000,
        toolCount: 1,
        filesRead: [],
        filesWritten: [],
        activity: [],
        outputTail: [],
        error: "HTTP 500",
      },
      {
        id: "sub-int",
        toolCallId: "tc-int",
        parentId: null,
        depth: 1,
        role: "Writer",
        mode: "worker",
        goal: "Send note",
        taskIndex: 2,
        taskCount: 3,
        status: "interrupted",
        startedAt: Date.now() - 3_000,
        updatedAt: Date.now() - 1_000,
        toolCount: 0,
        filesRead: [],
        filesWritten: [],
        activity: [],
        outputTail: [],
      },
    ];

    const view = render(<SubagentGroup items={subagents} />);

    const statusEl = view.getByRole("status");
    expect(statusEl.textContent).toBe(
      "3 subagents · 1 done · 1 failed · 1 interrupted",
    );
    expect(statusEl.className).toContain("text-destructive");

    // PromptDock renders QueueList with Steer & Remove actions and uses `.prompt-dock-glass`.
    const steered: string[] = [];
    const removed: string[] = [];
    const dockView = render(
      <PromptDock
        busy
        goal={null}
        onGoalControl={async () => {}}
        onRemoveQueue={(id) => removed.push(id)}
        onSteerQueue={(id) => steered.push(id)}
        queue={[
          { id: "q-1", text: "Check mobile layout too", mode: "queued" },
          { id: "q-2", text: "Focus on tests", mode: "steered" },
        ]}
        todos={[]}
      />,
    );
    const dockEl = dockView.container.querySelector("[data-prompt-dock]");
    expect(dockEl?.className).toContain("prompt-dock-glass");
    expect(dockEl?.className).not.toContain("bg-surface/65");
    expect(dockView.getByText("Queued · next")).toBeTruthy();
    expect(dockView.getByText("Steer · after this step")).toBeTruthy();

    fireEvent.click(dockView.getByRole("button", { name: "Steer" }));
    expect(steered).toEqual(["q-1"]);

    const removeButtons = dockView.getAllByRole("button", {
      name: "Remove queued message",
    });
    const firstRemove = removeButtons[0];
    if (!firstRemove) throw new Error("Expected remove button");
    fireEvent.click(firstRemove);
    expect(removed).toEqual(["q-1"]);
  });
});
