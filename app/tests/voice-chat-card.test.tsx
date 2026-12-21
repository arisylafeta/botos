import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { VoiceChatCard } from "@/components/channels/voice-chat-card";
import type { VoiceChatEntry } from "@/lib/voice/archive";
import { settleReactWork } from "./settle-react-work";

/**
 * A voice call in a conversation is one quiet line. Saved, it opens the call in Voice chats. Not yet
 * saved, it expands in place to the transcript and the retry, so nothing said is out of reach.
 */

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

function call(overrides: Partial<VoiceChatEntry> = {}): VoiceChatEntry {
  return {
    id: "voice-1",
    channelId: "c",
    anchorMessageId: null,
    startedAt: "2026-12-20T10:00:00.000Z",
    endedAt: "2026-12-20T10:00:33.000Z",
    durationSeconds: 33,
    transcript: [
      { id: "t1", role: "user", text: "Plan the launch." },
      { id: "t2", role: "assistant", text: "Here is a plan." },
    ],
    summary:
      "Planned the product launch timeline, owners, and the open risks for next week.",
    summaryStatus: "ready",
    ...overrides,
  };
}

function draw(entry: VoiceChatEntry) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <VoiceChatCard call={entry} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(<RouterProvider router={router} />);
}

test("a saved call is one line that opens it in Voice chats", async () => {
  const view = draw(call());
  const link = await waitFor(() => {
    const found = view.container.querySelector("a");
    if (!found) throw new Error("no link yet");
    return found;
  });
  expect(link.getAttribute("href")).toBe("/voice-chats?session=voice-1");
  expect(link.textContent).toContain("Voice chat");
  expect(link.textContent).toContain("00:33");
  // One clean line: the summary is cut on a word, not printed whole.
  expect(link.textContent).toContain("…");
  expect(link.textContent).not.toContain("next week");
  // No transcript in the timeline; it lives on the archive page.
  expect(view.queryByText("Plan the launch.")).toBeNull();
});

test("an unsaved call expands in place to its transcript and the retry", async () => {
  const view = draw(
    call({
      summary: null,
      summaryStatus: "failed",
      saveState: "unsaved",
      saveError: "Could not save this voice chat.",
    }),
  );
  const pill = await view.findByRole("button", { expanded: false });
  expect(pill.closest('[data-tone="attention"]')).not.toBeNull();
  expect(view.container.querySelector("a")).toBeNull();
  expect(view.queryByText("Plan the launch.")).toBeNull();
  fireEvent.click(pill);
  expect(pill.getAttribute("aria-expanded")).toBe("true");
  expect(view.getByText("Plan the launch.")).toBeTruthy();
  expect(view.getByText("Could not save this voice chat.")).toBeTruthy();
  expect(view.getByRole("button", { name: "Retry save" })).toBeTruthy();
});

test("a saved call whose summary failed keeps the retry and links to the archive", async () => {
  const view = draw(call({ summary: null, summaryStatus: "failed" }));
  fireEvent.click(await view.findByRole("button", { expanded: false }));
  expect(view.getByRole("button", { name: "Retry summary" })).toBeTruthy();
  expect(view.getByRole("link", { name: "Open" }).getAttribute("href")).toBe(
    "/voice-chats?session=voice-1",
  );
});
