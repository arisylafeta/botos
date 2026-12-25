import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryInspector } from "@/components/memory/memory-inspector";
import type { MemoryRecord } from "@/lib/memory";
import {
  MEMORY,
  memoryBody,
  memoryContract,
  problem,
  requestOf,
  served,
} from "./learning-api";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function makeMemory(overrides: Record<string, unknown> = {}): MemoryRecord {
  return memoryBody({
    id: "m1",
    content: "I prefer concise status updates.",
    formedBy: "bot",
    formedByBotId: "expenses",
    provenance: "Learned in conversation",
    reviewState: "unreviewed",
    enabled: true,
    updatedAt: "2026-10-09T10:00:00Z",
    createdAt: "2026-10-08T09:00:00Z",
    ...overrides,
  }) as unknown as MemoryRecord;
}

const writes: { request: string; body: unknown }[] = [];

function serveMemoryApi(initial: MemoryRecord) {
  writes.length = 0;
  let current = initial;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = requestOf(input, init);
    if (
      request.method === "PATCH" &&
      request.path === MEMORY.memory(current.id)
    ) {
      writes.push({
        request: `${request.method} ${request.path}`,
        body: request.body,
      });
      current = {
        ...current,
        ...(request.body as Partial<MemoryRecord>),
      };
      return served(memoryContract.UpdateMemoryResponse, current);
    }
    if (
      request.method === "DELETE" &&
      request.path === MEMORY.memory(current.id)
    ) {
      writes.push({
        request: `${request.method} ${request.path}`,
        body: request.body,
      });
      return new Response(null, { status: 204 });
    }
    return problem(404, "Not found.", "NOT_FOUND");
  }) as unknown as typeof fetch;
}

function draw(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

test("renders memory content, metadata, and allows editing + saving", async () => {
  const record = makeMemory({ reviewState: "confirmed" });
  serveMemoryApi(record);
  const user = userEvent.setup({ document });
  const view = draw(<MemoryInspector botName="Expenses" memory={record} />);

  const textarea = view.getByLabelText("Content") as HTMLTextAreaElement;
  expect(textarea.value).toBe("I prefer concise status updates.");
  expect(view.getByText("Expenses")).toBeTruthy();

  await user.clear(textarea);
  await user.type(textarea, "Always send weekly summaries on Friday.");
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));

  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `PATCH ${MEMORY.memory("m1")}`,
      body: { content: "Always send weekly summaries on Friday." },
    }),
  );
});

test("triggers Verify on an unreviewed memory", async () => {
  const record = makeMemory({ reviewState: "unreviewed" });
  serveMemoryApi(record);
  const view = draw(<MemoryInspector botName="Expenses" memory={record} />);

  expect(view.getByText("Held back from recall until verified.")).toBeTruthy();
  const verifyButtons = view.getAllByRole("button", { name: "Verify" });
  expect(verifyButtons.length).toBeGreaterThan(0);
  fireEvent.click(verifyButtons[0]!);

  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `PATCH ${MEMORY.memory("m1")}`,
      body: { reviewState: "confirmed" },
    }),
  );
});

test("triggers Forget after confirmation and calls onDeleted", async () => {
  const record = makeMemory({ reviewState: "confirmed" });
  serveMemoryApi(record);
  const onDeleted = mock(() => {});
  const view = draw(
    <MemoryInspector
      botName="Expenses"
      memory={record}
      onDeleted={onDeleted}
    />,
  );

  fireEvent.click(view.getByRole("button", { name: "Forget" }));
  const confirmButton = await view.findByRole("button", {
    name: "Forget Memory",
  });
  fireEvent.click(confirmButton);

  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `DELETE ${MEMORY.memory("m1")}`,
      body: null,
    }),
  );
  await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
});
