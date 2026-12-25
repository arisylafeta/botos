import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Message } from "@openbot/shared/ag-ui-types";
import { cleanup, render } from "@testing-library/react";
import {
  BotWorkingStrip,
  workingStepOf,
} from "@/components/channels/bot-working-strip";
import {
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

test("ThinkingIndicator renders only shimmering label with status role, zero pixel grid, and strips ellipses", () => {
  const view = render(<ThinkingIndicator>Thinking…</ThinkingIndicator>);
  const indicator = view.getByRole("status");
  expect(indicator.querySelector('[data-slot="pixel-grid"]')).toBeNull();
  expect(indicator.querySelector(".chat-pixel-cell")).toBeNull();
  const label = indicator.querySelector(".chat-shimmer-label");
  expect(label?.textContent).toBe("Thinking");
  expect(indicator.textContent).not.toContain("…");
  expect(indicator.textContent).not.toContain("...");
});

test("BotWorkingStrip renders dancing working Bot avatar + shimmering text with zero pixel grid or dots", () => {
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
  const workingAvatar = strip?.querySelector('[data-agent-status="working"]');
  expect(workingAvatar).not.toBeNull();
  expect(workingAvatar?.querySelector("svg")).not.toBeNull();
  expect(strip?.querySelector('[data-slot="pixel-grid"]')).toBeNull();
  expect(strip?.querySelector(".chat-pixel-cell")).toBeNull();
  const shimmer = strip?.querySelector(".chat-shimmer-label");
  expect(shimmer?.textContent).toBe(
    "Creating an artifact · Portfolio dashboard",
  );
  expect(strip?.querySelector(".animate-pulse")).toBeNull();
  expect(strip?.querySelector(".animate-bounce")).toBeNull();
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

test("MessageList streaming reasoning uses ThinkingIndicator shimmer without pixel grid or ellipsis", () => {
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
  expect(reasoning?.querySelector(".chat-pixel-cell")).toBeNull();
  expect(reasoning?.querySelector('[data-slot="pixel-grid"]')).toBeNull();
  expect(reasoning?.querySelector(".chat-shimmer-label")?.textContent).toBe(
    "Thinking",
  );
});

test("styles.css defines chat-shimmer-label with theme tokens and reduced motion, and omits pixel grid CSS", () => {
  const css = readFileSync(
    new URL("../src/styles.css", import.meta.url),
    "utf8",
  );
  expect(css).not.toContain("@keyframes chat-pixel-on");
  expect(css).not.toContain(".chat-pixel-cell");
  expect(css).toContain("@keyframes chat-shimmer-text");
  expect(css).toContain(".chat-shimmer-label");
  expect(css).toContain("var(--muted-foreground)");
  expect(css).toContain("var(--foreground)");
});
