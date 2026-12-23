import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  AssistantMessageActions,
  extractAssistantText,
} from "@/components/chat/assistant-message-actions";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("extractAssistantText joins non-empty text parts and ignores tool parts", () => {
  expect(
    extractAssistantText([
      { type: "text", text: "First paragraph." },
      {
        type: "tool-web_search",
        toolCallId: "t1",
        state: "output-available",
        input: {},
        output: {},
      } as never,
      { type: "text", text: "  Second paragraph.  " },
    ]),
  ).toBe("First paragraph.\n\nSecond paragraph.");
});

test("actions stay hidden and disabled while streaming, then reveal cleanly when done", () => {
  const view = render(
    <AssistantMessageActions
      isLatest
      live
      onRetry={() => undefined}
      text="Streaming reply"
    />,
  );
  const bar = view.container.querySelector(
    '[data-slot="assistant-message-actions"]',
  ) as HTMLElement;
  expect(bar.className).toContain("opacity-0");
  expect(bar.className).toContain("pointer-events-none");
  expect(
    (
      view.getByRole("button", {
        name: "Copy response",
        hidden: true,
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);

  view.rerender(
    <AssistantMessageActions
      isLatest
      live={false}
      onRetry={() => undefined}
      text="Streaming reply"
    />,
  );
  expect(bar.className).toContain("opacity-100");
  expect(
    (view.getByRole("button", { name: "Copy response" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});

test("Copy writes to clipboard, Retry calls onRetry on latest turn, and thumbs toggle mutually exclusively", async () => {
  let copiedText = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (value: string) => {
        copiedText = value;
      },
    },
  });

  let retries = 0;
  const view = render(
    <AssistantMessageActions
      isLatest
      live={false}
      onRetry={() => {
        retries += 1;
      }}
      text="Hello from Supabots"
    />,
  );

  fireEvent.click(view.getByRole("button", { name: "Copy response" }));
  await waitFor(() => {
    expect(copiedText).toBe("Hello from Supabots");
    expect(view.getByRole("button", { name: "Copied" })).toBeTruthy();
  });

  fireEvent.click(view.getByRole("button", { name: "Retry response" }));
  expect(retries).toBe(1);

  const up = view.getByRole("button", { name: "Good response" });
  const down = view.getByRole("button", { name: "Bad response" });
  fireEvent.click(up);
  expect(up.getAttribute("aria-pressed")).toBe("true");
  expect(down.getAttribute("aria-pressed")).toBe("false");

  fireEvent.click(down);
  expect(up.getAttribute("aria-pressed")).toBe("false");
  expect(down.getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(down);
  expect(down.getAttribute("aria-pressed")).toBe("false");
});

test("Retry button is omitted on older (non-latest) assistant messages", () => {
  const view = render(
    <AssistantMessageActions
      isLatest={false}
      live={false}
      onRetry={() => undefined}
      text="Earlier reply"
    />,
  );
  expect(view.queryByRole("button", { name: "Retry response" })).toBeNull();
  expect(view.getByRole("button", { name: "Copy response" })).toBeTruthy();
});
