import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  answerMessageId,
  HANDED_OVER,
  handoffInputMessageId,
} from "@openbot/shared/handoff-markers";
import { cleanup, render } from "@testing-library/react";
import { MessageList } from "../src/components/chat/message-list";
import { ToolPartRenderer } from "../src/components/chat/tool-part-renderer";
import type { BotChatMessage } from "../src/lib/chat/types";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const botOf = (botIdOrName: string) => {
  const key = botIdOrName.toLowerCase();
  if (key === "alpha" || key === "bot-a") {
    return {
      id: "bot-a",
      name: "Alpha",
      avatarSeed: "seed-alpha",
      href: "/channel/chan-alpha",
    };
  }
  if (key === "beta" || key === "bot-b") {
    return {
      id: "bot-b",
      name: "Beta",
      avatarSeed: "seed-beta",
      href: "/channel/chan-beta",
    };
  }
  return undefined;
};

describe("MessageList bot-to-bot handoff rendering", () => {
  test("renders From <Bot A> input bubble with file card and Answered by <Bot B> attribution", () => {
    const messages: BotChatMessage[] = [
      {
        id: handoffInputMessageId("bot-a", "run-1"),
        role: "user",
        parts: [
          {
            type: "file",
            url: "/api/attachments/99999999-9999-4999-8999-999999999999",
            mediaType: "image/png",
            filename: "brief.png",
          },
          { type: "text", text: "Please review this design brief." },
        ],
      },
      {
        id: answerMessageId("bot-b", "run-2"),
        role: "assistant",
        parts: [{ type: "text", text: "Looks great — ready to publish." }],
      },
      {
        id: "user-normal",
        role: "user",
        parts: [{ type: "text", text: "Thanks!" }],
      },
    ];

    const view = render(
      <MessageList
        botName="Beta"
        botOf={botOf}
        botSeed="seed-beta"
        isStreaming={false}
        messages={messages}
      />,
    );

    const handoffBubble = view.container.querySelector(
      '[data-handoff-from="bot-a"]',
    );
    expect(handoffBubble).toBeTruthy();
    expect(handoffBubble?.textContent).toContain("From Alpha");
    expect(handoffBubble?.textContent).toContain(
      "Please review this design brief.",
    );
    expect(handoffBubble?.querySelector('img[alt="brief.png"]')).not.toBeNull();
    expect(handoffBubble?.textContent).not.toContain("PNG image");
    expect(handoffBubble?.textContent).not.toContain("0 bytes");
    expect(handoffBubble?.querySelector("a")?.getAttribute("href")).toBe(
      "/channel/chan-alpha",
    );

    const answerRow = view.container.querySelector('[data-speaker="bot-b"]');
    expect(answerRow).toBeTruthy();
    expect(answerRow?.textContent).toContain("Answered by Beta");
    expect(answerRow?.textContent).toContain("Looks great — ready to publish.");
    expect(answerRow?.querySelector("a")?.getAttribute("href")).toBe(
      "/channel/chan-beta",
    );

    // Normal user message is NOT marked as a handoff.
    expect(view.container.querySelectorAll("[data-handoff-from]")).toHaveLength(
      1,
    );
    expect(view.container.querySelectorAll("[data-speaker]")).toHaveLength(1);
    // Strict Supabots branding: zero OpenBot / BotOS copy.
    expect(view.container.textContent).not.toMatch(/OpenBot|BotOS/i);
  });
});

describe("ToolPartRenderer message_bot inline handoff pill", () => {
  test("renders accepted handoff with target Bot link", () => {
    const view = render(
      <ToolPartRenderer
        botOf={botOf}
        part={{
          type: "tool-message_bot",
          toolCallId: "tc-1",
          state: "output-available",
          input: { bot: "Beta", task: "Check billing" },
          output: `${HANDED_OVER}Beta. Waiting for reply.`,
        }}
      />,
    );

    const pill = view.container.querySelector('[data-slot="handoff-pill"]');
    expect(pill?.getAttribute("data-handoff-status")).toBe("accepted");
    expect(pill?.textContent).toContain("Handed to Beta");
    expect(pill?.querySelector("a")?.getAttribute("href")).toBe(
      "/channel/chan-beta",
    );
    expect(pill?.textContent).not.toMatch(/OpenBot|BotOS/i);
  });

  test("renders refused handoff clearly with refusal reason", () => {
    const view = render(
      <ToolPartRenderer
        botOf={botOf}
        part={{
          type: "tool-message_bot",
          toolCallId: "tc-2",
          state: "output-available",
          input: { bot: "Beta", task: "Check billing" },
          output: "Nothing was sent: attachment not available.",
        }}
      />,
    );

    const pill = view.container.querySelector('[data-slot="handoff-pill"]');
    expect(pill?.getAttribute("data-handoff-status")).toBe("refused");
    expect(pill?.textContent).toContain("Couldn't hand off to Beta");
    expect(pill?.textContent).toContain(
      "Nothing was sent: attachment not available.",
    );
  });
});
