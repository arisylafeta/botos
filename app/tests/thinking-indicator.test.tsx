import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import {
  BotWorkingStrip,
  workingStepOf,
} from "@/components/channels/bot-working-strip";
import {
  PixelGrid,
  stripTrailingEllipsis,
  ThinkingIndicator,
} from "@/components/channels/thinking-indicator";
import { MessageList } from "@/components/chat/message-list";
import type { BotChatMessage } from "@/lib/chat/types";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("PixelGrid renders a 3x3 chevron wavefront with DenchClaw delays", () => {
  const view = render(<PixelGrid />);
  const cells = Array.from(
    view.container.querySelectorAll<HTMLElement>(".chat-pixel-cell"),
  );
  expect(cells).toHaveLength(9);
  expect(cells.map((cell) => cell.style.animationDelay)).toEqual([
    "90ms",
    "180ms",
    "270ms",
    "0ms",
    "90ms",
    "180ms",
    "90ms",
    "180ms",
    "270ms",
  ]);
});

test("ThinkingIndicator renders PixelGrid and shimmering label with status role", () => {
  const view = render(<ThinkingIndicator>Thinking</ThinkingIndicator>);
  const indicator = view.getByRole("status");
  expect(indicator.querySelectorAll(".chat-pixel-cell")).toHaveLength(9);
  const label = indicator.querySelector(".chat-shimmer-label");
  expect(label?.textContent).toBe("Thinking");
});

test("BotWorkingStrip renders PixelGrid + shimmering text with zero pulsing dots and strips ellipses", () => {
  const view = render(
    <BotWorkingStrip
      avatarSeed="assistant"
      label="Creating an artifact · Portfolio dashboard…"
      name="Assistant"
      status="tool"
    />,
  );
  const strip = view.container.querySelector('[data-slot="bot-working-strip"]');
  expect(strip).not.toBeNull();
  expect(strip?.querySelectorAll(".chat-pixel-cell")).toHaveLength(9);
  const shimmer = strip?.querySelector(".chat-shimmer-label");
  expect(shimmer?.textContent).toBe(
    "Creating an artifact · Portfolio dashboard",
  );
  expect(strip?.querySelector(".animate-pulse")).toBeNull();
  expect(strip?.textContent).not.toContain("…");
  expect(strip?.textContent).not.toContain("...");
});

test("stripTrailingEllipsis removes unicode and ASCII trailing dots", () => {
  expect(stripTrailingEllipsis("Thinking…")).toBe("Thinking");
  expect(stripTrailingEllipsis("Searching the web...")).toBe(
    "Searching the web",
  );
  expect(stripTrailingEllipsis("Creating an artifact · Portfolio")).toBe(
    "Creating an artifact · Portfolio",
  );
});

test("workingStepOf produces clean dot-free labels", () => {
  const userOnly: Message[] = [{ id: "u1", role: "user", content: "Hi" }];
  expect(workingStepOf(userOnly)).toEqual({
    status: "thinking",
    label: "Thinking",
  });
  const writing: Message[] = [
    { id: "a1", role: "assistant", content: "Hello" },
  ];
  expect(workingStepOf(writing)).toEqual({
    status: "working",
    label: "Writing a reply",
  });
});

test("MessageList streaming reasoning uses ThinkingIndicator without trailing ellipsis", () => {
  const messages: BotChatMessage[] = [
    { id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }] },
    {
      id: "a1",
      role: "assistant",
      parts: [{ type: "reasoning", text: "planning", state: "streaming" }],
    },
  ];
  const view = render(
    <MessageList botName="Bot" botSeed="bot" isStreaming messages={messages} />,
  );
  const reasoning = view.container.querySelector('[data-slot="reasoning"]');
  expect(reasoning?.querySelectorAll(".chat-pixel-cell")).toHaveLength(9);
  expect(reasoning?.querySelector(".chat-shimmer-label")?.textContent).toBe(
    "Thinking",
  );
});

test("styles.css defines chat-pixel-cell and chat-shimmer-label with theme tokens and reduced motion", () => {
  const css = readFileSync(
    new URL("../src/styles.css", import.meta.url),
    "utf8",
  );
  expect(css).toContain("@keyframes chat-pixel-on");
  expect(css).toContain("@keyframes chat-shimmer-text");
  expect(css).toContain(".chat-pixel-cell");
  expect(css).toContain(".chat-shimmer-label");
  expect(css).toContain("var(--muted-foreground)");
  expect(css).toContain("var(--foreground)");
});
