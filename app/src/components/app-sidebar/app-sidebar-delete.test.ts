import { describe, expect, test } from "bun:test";
import { deleteBotQuestion } from "@/components/channels/delete-bot-dialog";
import type { ChannelSummary } from "@/lib/channels/queries";
import { botRoster, canonicalDirectChannels } from "./app-sidebar";

function makeChannel(overrides: Partial<ChannelSummary>): ChannelSummary {
  return {
    id: "channel-1",
    name: "General Assistant",
    agentIds: ["general-assistant"],
    threadId: "thread-1",
    active: true,
    summary: null,
    opening: null,
    lastMessage: "Hello",
    lastMessagePreview: "Hello",
    lastMessageAt: "2026-12-22T12:00:00.000Z",
    lastMessageAgentId: "general-assistant",
    createdAt: "2026-12-22T11:00:00.000Z",
    pinned: false,
    lastReadAt: "2026-12-22T12:00:00.000Z",
    canRename: true,
    ...overrides,
  };
}

describe("sidebar deleted-Bot filtering", () => {
  test("canonicalDirectChannels omits inactive direct channels of deleted Bots", () => {
    const live = makeChannel({
      id: "ch-live",
      agentIds: ["general-assistant"],
      active: true,
    });
    const deleted = makeChannel({
      id: "ch-deleted",
      name: "Your Bot",
      agentIds: ["picked-harness"],
      active: false,
    });

    const canonical = canonicalDirectChannels([live, deleted]);
    expect(canonical.has("general-assistant")).toBe(true);
    expect(canonical.has("picked-harness")).toBe(false);
  });

  test("botRoster drops deleted Bots once their direct channel is inactive", () => {
    const live = makeChannel({
      id: "ch-live",
      agentIds: ["general-assistant"],
      active: true,
    });
    const deleted = makeChannel({
      id: "ch-deleted",
      name: "Your Bot",
      agentIds: ["picked-harness"],
      active: false,
    });

    const roster = botRoster(
      [
        { id: "general-assistant", name: "General Assistant" },
        { id: "knowledge", name: "Knowledge" },
      ],
      [live, deleted],
    );
    expect(roster.map((entry) => entry.agentId)).toEqual([
      "general-assistant",
      "knowledge",
    ]);
  });

  test("deleteBotQuestion names the Bot or falls back cleanly", () => {
    expect(deleteBotQuestion("General Assistant")).toBe(
      "Delete “General Assistant”?",
    );
    expect(deleteBotQuestion("")).toBe("Delete this Bot?");
  });
});
