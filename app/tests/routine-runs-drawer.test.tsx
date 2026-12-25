import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  formatRunDuration,
  RoutineRunsDrawer,
  type RunsDrawerTarget,
} from "@/components/routines/routine-runs-drawer";
import type { ResponsibilityRecord } from "@/lib/responsibilities";
import type { RoutineRecord } from "@/lib/routines/queries";
import { goalRunsPath, pathOf, routineRunsPath } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

const NativeResponse = globalThis.Response;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function makeRoutine(overrides: Partial<RoutineRecord> = {}): RoutineRecord {
  return {
    id: "routine-1",
    botId: "bot-1",
    schedule: "Weekdays at 09:00",
    cron: "0 9 * * 1-5",
    timezone: "UTC",
    instruction: "Post the standup summary.",
    title: "Daily standup",
    conversation: {
      id: "channel-1",
      name: null,
      title: "Standup",
      gone: false,
    },
    enabled: true,
    nextRunAt: "2999-01-01T09:00:00.000Z",
    lastRun: null,
    createdAt: "2026-10-01T09:00:00.000Z",
    updatedAt: "2026-10-01T09:00:00.000Z",
    goalId: null,
    ...overrides,
  };
}

function makeGoal(
  overrides: Partial<ResponsibilityRecord> = {},
): ResponsibilityRecord {
  return {
    id: "goal-1",
    botId: "bot-1",
    conversationId: "channel-1",
    threadId: "thread-1",
    title: "Reconcile invoices",
    instruction: "Check invoices every Friday.",
    successCriteria: "All invoices matched.",
    status: "active",
    progress: "",
    lastResult: null,
    subscriptions: [],
    recurring: false,
    endsWhenMet: false,
    createdAt: "2026-10-01T09:00:00.000Z",
    updatedAt: "2026-10-01T09:00:00.000Z",
    completedAt: null,
    ...overrides,
  };
}

function renderDrawer(target: RunsDrawerTarget) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <RoutineRunsDrawer onOpenChange={() => {}} target={target} />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

test("formatRunDuration formats sub-second, seconds, minutes, hours, and handles invalid ranges", () => {
  expect(
    formatRunDuration("2026-10-01T09:00:00.000Z", "2026-10-01T09:00:00.450Z"),
  ).toBe("450ms");
  expect(
    formatRunDuration("2026-10-01T09:00:00.000Z", "2026-10-01T09:00:04.500Z"),
  ).toBe("4.5s");
  expect(
    formatRunDuration("2026-10-01T09:00:00.000Z", "2026-10-01T09:00:25.000Z"),
  ).toBe("25s");
  expect(
    formatRunDuration("2026-10-01T09:00:00.000Z", "2026-10-01T09:02:15.000Z"),
  ).toBe("2m 15s");
  expect(
    formatRunDuration("2026-10-01T09:00:00.000Z", "2026-10-01T11:30:00.000Z"),
  ).toBe("2h 30m");
  expect(formatRunDuration(null, "2026-10-01T09:00:05.000Z")).toBeNull();
  expect(formatRunDuration("2026-10-01T09:00:05.000Z", null)).toBeNull();
  expect(
    formatRunDuration("2026-10-01T09:00:10.000Z", "2026-10-01T09:00:05.000Z"),
  ).toBeNull();
});

test("renders routine runs with source, duration badge, and error message", async () => {
  const routine = makeRoutine();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (pathOf(input) === routineRunsPath(routine.id)) {
      return NativeResponse.json({
        runs: [
          {
            id: "run-1",
            source: "manual",
            status: "succeeded",
            startedAt: "2026-10-01T09:00:00.000Z",
            finishedAt: "2026-10-01T09:00:12.000Z",
            error: null,
          },
          {
            id: "run-2",
            source: "scheduled",
            status: "failed",
            startedAt: "2026-10-01T08:00:00.000Z",
            finishedAt: "2026-10-01T08:01:05.000Z",
            error: "Rate limit exceeded",
          },
        ],
        nextCursor: null,
      });
    }
    return new NativeResponse("Not found", { status: 404 });
  }) as typeof fetch;

  renderDrawer({ kind: "routine", routine, botName: "Ada" });

  await waitFor(() => {
    expect(document.body.textContent).toContain("Daily standup");
    expect(document.body.textContent).toContain("12s");
    expect(document.body.textContent).toContain("1m 5s");
    expect(document.body.textContent).toContain("Rate limit exceeded");
  });
});

test("renders empty state when a routine has no runs yet", async () => {
  const routine = makeRoutine({ id: "routine-empty" });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (pathOf(input) === routineRunsPath(routine.id)) {
      return NativeResponse.json({ runs: [], nextCursor: null });
    }
    return new NativeResponse("Not found", { status: 404 });
  }) as typeof fetch;

  renderDrawer({ kind: "routine", routine, botName: "Ada" });

  await waitFor(() => {
    expect(document.body.textContent).toContain("No runs yet");
  });
});

test("renders loading state while routine runs are pending", async () => {
  const routine = makeRoutine({ id: "routine-loading" });
  let resolveFetch: ((response: Response) => void) | null = null;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    if (pathOf(input) === routineRunsPath(routine.id)) {
      return new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      });
    }
    return Promise.resolve(new NativeResponse("Not found", { status: 404 }));
  }) as typeof fetch;

  renderDrawer({ kind: "routine", routine, botName: "Ada" });

  await waitFor(() => {
    const status = document.body.querySelector(
      '[role="status"][aria-label="Loading routine runs"]',
    );
    expect(status).not.toBeNull();
  });

  resolveFetch?.(NativeResponse.json({ runs: [], nextCursor: null }));
});

test("renders goal runs with duration and collapsible output", async () => {
  const goal = makeGoal();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (pathOf(input) === goalRunsPath(goal.id)) {
      return NativeResponse.json({
        runs: [
          {
            id: "grun-1",
            status: "succeeded",
            createdAt: "2026-10-01T09:00:00.000Z",
            startedAt: "2026-10-01T09:00:00.000Z",
            finishedAt: "2026-10-01T09:00:03.200Z",
            error: null,
            waiting: null,
            replyText: "Matched all 14 invoices cleanly.",
          },
        ],
        nextCursor: null,
      });
    }
    return new NativeResponse("Not found", { status: 404 });
  }) as typeof fetch;

  renderDrawer({ kind: "goal", goal, botName: "Ada" });

  await waitFor(() => {
    expect(document.body.textContent).toContain("Reconcile invoices");
    expect(document.body.textContent).toContain("3.2s");
    expect(document.body.textContent).toContain(
      "Matched all 14 invoices cleanly.",
    );
  });

  const toggle = Array.from(document.body.querySelectorAll("button")).find(
    (btn) => btn.textContent?.includes("Hide output"),
  );
  expect(toggle).toBeDefined();
  if (toggle) {
    fireEvent.click(toggle);
  }
  await waitFor(() => {
    expect(document.body.textContent).toContain("Show output");
    expect(document.body.textContent).not.toContain(
      "Matched all 14 invoices cleanly.",
    );
  });
});
