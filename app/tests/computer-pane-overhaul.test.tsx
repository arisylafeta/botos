import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { type ReactElement, useState } from "react";
import { ComputerChatControls } from "@/components/computer/computer-controls";
import { ComputerViewPanel } from "@/components/computer/computer-panel";
import { ComputerTerminal } from "@/components/computer/computer-terminal";
import { ME_PATH, meResponse } from "./accounts-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Regressions pinned by the Computer Pane overhaul review:
 * - B1: Taking control in Terminal on `/bot` must preserve `view="terminal"` when
 *   `ComputerChatControls` fires `onOpenChange(true)`.
 * - M2: Failed `Take control` / `Hand back` inside Terminal surfaces an inline alert.
 * - M5: Switching Browser ↔ Terminal keeps the Terminal WebSocket and xterm instance mounted.
 */

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static created: SocketDouble[] = [];

  readyState = SocketDouble.OPEN;
  binaryType = "blob";
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly url: string) {
    SocketDouble.created.push(this);
    queueMicrotask(() => this.onopen?.());
  }

  send() {}

  close() {
    this.closed = true;
    this.readyState = SocketDouble.CLOSED;
    this.onclose?.();
  }
}

let holder: "bot" | "human" = "bot";
let failTake = false;
let originalWebSocket: typeof WebSocket;
let originalFetch: typeof fetch;
let originalIntersectionObserver: typeof IntersectionObserver | undefined;

beforeAll(() => {
  GlobalRegistrator.register();
  originalWebSocket = globalThis.WebSocket;
  originalFetch = globalThis.fetch;
  originalIntersectionObserver = globalThis.IntersectionObserver;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
  Reflect.deleteProperty(globalThis, "IntersectionObserver");
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://openbot.test").pathname;
    if (path.endsWith("/control/take")) {
      if (failTake) {
        return Response.json({ error: "Computer busy." }, { status: 500 });
      }
      holder = "human";
    }
    if (path.endsWith("/control/release")) holder = "bot";
    if (path.includes("/control")) {
      return Response.json({
        holder,
        since: "2026-12-23T00:00:00.000Z",
        requested: false,
        transitioning: false,
        request:
          holder === "human"
            ? { id: "r1", status: "taken", reason: "", source: "manual" }
            : { id: "r1", status: "waiting", reason: "", source: "manual" },
      });
    }
    if (path === ME_PATH) {
      return meResponse({ user: { id: "ada", name: "Ada" } });
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  holder = "bot";
  failTake = false;
  SocketDouble.created = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  globalThis.fetch = originalFetch;
  if (originalIntersectionObserver) {
    globalThis.IntersectionObserver = originalIntersectionObserver;
  }
  GlobalRegistrator.unregister();
});

function renderWithQueries(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

test("B1: taking control in Terminal preserves view='terminal' when ComputerChatControls fires onOpenChange(true)", async () => {
  function RouteHarness() {
    const [view, setView] = useState<"browser" | "terminal" | undefined>(
      "terminal",
    );
    const [watch, setWatch] = useState(true);
    const showComputer = (open: boolean, nextView?: "browser" | "terminal") => {
      setWatch(open);
      setView(open ? nextView : undefined);
    };
    return (
      <div>
        <ComputerChatControls
          computerId="b1-bot"
          onOpenChange={(next) => showComputer(next, view)}
          open={watch}
        />
        <span data-testid="active-view">{view ?? "none"}</span>
        <ComputerViewPanel
          agentId="b1-bot"
          view={view === "terminal" ? "terminal" : "browser"}
        />
      </div>
    );
  }

  const view = renderWithQueries(<RouteHarness />);
  const take = await waitFor(() => {
    const btn = view.getByRole("button", { name: "Take control" });
    expect(btn.hasAttribute("disabled")).toBe(false);
    return btn;
  });

  act(() => take.click());
  await waitFor(() =>
    expect(view.getByRole("button", { name: "Hand back" })).toBeTruthy(),
  );
  // Active tab stays Terminal and the terminal socket was never torn down.
  expect(view.getByTestId("active-view").textContent).toBe("terminal");
  expect(SocketDouble.created.length).toBe(1);
  expect(SocketDouble.created[0]?.closed).toBe(false);
});

test("M5: switching Terminal → Browser → Terminal keeps the terminal WebSocket mounted", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrap = (view: "browser" | "terminal") => (
    <QueryClientProvider client={queryClient}>
      <ComputerViewPanel agentId="keepalive-bot" view={view} />
    </QueryClientProvider>
  );

  const view = render(wrap("terminal"));
  await waitFor(() => expect(SocketDouble.created.length).toBe(1));
  const firstSocket = SocketDouble.created[0];

  view.rerender(wrap("browser"));
  expect(firstSocket?.closed).toBe(false);

  view.rerender(wrap("terminal"));
  expect(SocketDouble.created.length).toBe(1);
  expect(firstSocket?.closed).toBe(false);
});

test("M2: failed Take control in Terminal surfaces an inline error alert", async () => {
  failTake = true;
  const view = renderWithQueries(<ComputerTerminal computerId="err-bot" />);
  const take = await waitFor(() => {
    const btn = view.getByRole("button", { name: "Take control" });
    expect(btn.hasAttribute("disabled")).toBe(false);
    return btn;
  });

  act(() => take.click());
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toContain("Control could not be changed");
});
