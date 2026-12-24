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
import { splitTodo } from "@/components/channels/prompt-dock/todo-panel";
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
  it("renders GoalCard status phrases, expands contract, and fires pause/clear controls", async () => {
    const calls: Array<{ action: GoalControlAction; args?: unknown }> = [];
    const goal = makeGoal();

    expect(goalStatus(goal).label).toBe("Turn 3 of 15");
    expect(goalStatus(makeGoal({ status: "done", turns_used: 4 })).label).toBe(
      "Done in 4 turns",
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
        subagents={[]}
        todos={[]}
      />,
    );

    expect(view.getByText("Turn 3 of 15")).toBeTruthy();
    expect(view.getAllByText("Ship Action Board v1").length).toBeGreaterThan(0);

    fireEvent.click(view.getByRole("button", { name: "Goal" }));
    expect(view.getByText("All tests pass and staging is green")).toBeTruthy();
    expect(view.getByText("Verify dark & light modes")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Pause goal" }));
    await settleReactWork();
    expect(calls[0]?.action).toBe("goal.pause");

    fireEvent.click(view.getByRole("button", { name: "Clear goal" }));
    await settleReactWork();
    expect(calls[1]?.action).toBe("goal.clear");
  });

  it("renders TodoPanel with segmented progress, splitTodo details, cycle-safe nesting, and Hide done", () => {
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
      <PromptDock
        goal={null}
        onGoalControl={async () => {}}
        subagents={[]}
        todos={todos}
      />,
    );

    expect(view.getByText("1/4 done")).toBeTruthy();
    // Auto-expanded because done < total, and in_progress detail is auto-open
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

    const view = render(
      <PromptDock
        goal={null}
        onGoalControl={async () => {}}
        subagents={subagents}
        todos={[]}
      />,
    );

    expect(view.getByText("1 subagent running · 1 done")).toBeTruthy();
    expect(view.getByText("3 tools · 1.6k tokens")).toBeTruthy();

    const viewOutputBtn = view.getByRole("button", { name: "View output" });
    fireEvent.click(viewOutputBtn);
    expect(view.getByLabelText("Subagent output").textContent).toContain(
      "Passport QR deadline is Feb 18, 2027.",
    );
  });
});
