import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { frameFiring } from "@openbot/shared/routine-firing";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { BotChatMessage } from "@/lib/chat/types";
import { parseBackgroundEvent } from "./background-event-row";
import { MessageList } from "./message-list";

beforeAll(() => {
  GlobalRegistrator.register();
});

afterAll(() => {
  GlobalRegistrator.unregister();
});

afterEach(() => {
  cleanup();
});

describe("parseBackgroundEvent", () => {
  test("extracts concise summary and strips boilerplate from framed routine firings", () => {
    const raw = frameFiring(
      "Check Bitcoin price and summarize changes.\nInclude 24h volume.",
    );
    const parsed = parseBackgroundEvent(raw);
    expect(parsed).toEqual({
      kind: "routine",
      summary: "Check Bitcoin price and summarize changes.",
      detail: "Check Bitcoin price and summarize changes.\nInclude 24h volume.",
    });
  });

  test("extracts reason and instruction from scheduled follow-up prompts (raw or framed)", () => {
    const wakeUp = [
      "You scheduled this follow-up for yourself on 2026-12-23T03:00:00Z. Your reason: Verify the production deploy completed",
      "What you meant to do: Check /health and report status",
      "Pick it up now. Tell the person what you found or did, in a sentence or two.",
    ].join("\n");

    expect(parseBackgroundEvent(wakeUp)).toEqual({
      kind: "follow-up",
      summary: "Verify the production deploy completed",
      detail:
        "Verify the production deploy completed\n\nCheck /health and report status",
    });

    expect(parseBackgroundEvent(frameFiring(wakeUp))).toEqual({
      kind: "follow-up",
      summary: "Verify the production deploy completed",
      detail:
        "Verify the production deploy completed\n\nCheck /health and report status",
    });
  });

  test("returns null for ordinary user messages", () => {
    expect(
      parseBackgroundEvent("Hello, can you check my routines?"),
    ).toBeNull();
    expect(
      parseBackgroundEvent(
        "One of your routines is firing right now, on its schedule, and this is that firing.",
      ),
    ).toBeNull();
  });
});

describe("MessageList background event rendering", () => {
  test("renders fired routines and follow-ups as centered borderless accordions instead of user bubbles", () => {
    const routineText = frameFiring(
      "Morning briefing\nSummarize unread emails and calendar events.",
    );
    const followUpText =
      "You scheduled this follow-up for yourself on 2026-12-23T03:00:00Z. Your reason: Check deploy status\nPick it up now. Tell the person what you found or did, in a sentence or two.";

    const view = render(
      <MessageList
        botName="Ada"
        botSeed="ada"
        isStreaming={false}
        messages={[
          {
            id: "u-routine",
            role: "user",
            parts: [{ type: "text", text: routineText }],
          } satisfies BotChatMessage,
          {
            id: "u-followup",
            role: "user",
            parts: [{ type: "text", text: followUpText }],
          } satisfies BotChatMessage,
        ]}
      />,
    );

    const routineRow = view.container.querySelector(
      '[data-background-event="routine"]',
    ) as HTMLElement;
    const followUpRow = view.container.querySelector(
      '[data-background-event="follow-up"]',
    ) as HTMLElement;

    expect(routineRow).toBeTruthy();
    expect(followUpRow).toBeTruthy();
    // Neither renders as a right-aligned user bubble.
    expect(view.container.querySelector('[data-slot="bubble"]')).toBeNull();

    // Collapsed by default; expanding shows the clean instruction without system frame boilerplate.
    const trigger = routineRow.querySelector("button") as HTMLButtonElement;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(routineRow.textContent).toContain("Morning briefing");
    expect(routineRow.textContent).not.toContain(
      "One of your routines is firing right now",
    );

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const detail = routineRow.querySelector(
      '[data-slot="background-event-detail"]',
    ) as HTMLElement;
    expect(detail.className).toContain("liquid-inset");
    expect(detail.className).toContain("text-left");
    expect(detail.textContent).toContain(
      "Summarize unread emails and calendar events.",
    );
  });
});
