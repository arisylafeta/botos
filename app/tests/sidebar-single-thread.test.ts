import { expect, test } from "bun:test";
import {
  botRoster,
  canonicalDirectChannels,
} from "../src/components/app-sidebar/app-sidebar";
import {
  chosenGroupName,
  groupName,
  lastMessagePreviewOf,
} from "../src/lib/channels/label";
import type { ChannelSummary } from "../src/lib/channels/queries";

function channel(
  id: string,
  agentIds: string[],
  at: string | null,
  extra: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    name: agentIds.join(", "),
    agentIds,
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: at,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    ...extra,
  };
}

test("each Bot is represented by its most recent direct conversation", () => {
  const older = channel("old", ["a"], "2026-02-01T00:00:00.000Z");
  const newer = channel("new", ["a"], "2026-03-01T00:00:00.000Z");
  const group = channel("g", ["a", "b"], "2026-04-01T00:00:00.000Z");
  const task = channel("t", ["a"], "2026-05-01T00:00:00.000Z", { task: true });
  const picked = canonicalDirectChannels([older, group, task, newer]);
  expect([...picked.keys()]).toEqual(["a"]);
  expect(picked.get("a")?.id).toBe("new");
});

test("every Bot appears once: talked-to by recency, then the rest in list order", () => {
  const bots = [
    { id: "a", name: "Ada" },
    { id: "b", name: "Bo" },
    { id: "c", name: "Cy" },
    { id: "d", name: "Di" },
  ];
  const roster = botRoster(bots, [
    channel("c1", ["c"], "2026-01-02T00:00:00.000Z"),
    channel("b1", ["b"], "2026-03-02T00:00:00.000Z"),
    channel("b0", ["b"], "2026-01-01T00:00:00.000Z"),
  ]);
  expect(roster.map((entry) => entry.agentId)).toEqual(["b", "c", "a", "d"]);
  expect(roster[0]?.channel?.id).toBe("b1");
  expect(roster[0]?.name).toBe("Bo");
  expect(roster[2]?.channel).toBeUndefined();
});

test("a group is named by its chosen title, else its Bots", () => {
  expect(groupName({ name: "Ada, Bo", title: "Launch crew" })).toBe(
    "Launch crew",
  );
  expect(groupName({ name: "Ada, Bo", title: null, summary: "auto" })).toBe(
    "Ada, Bo",
  );
  // A server without `title` keeps a chosen name in `summary`.
  expect(groupName({ name: "Ada, Bo", summary: "Renamed" })).toBe("Renamed");
  expect(chosenGroupName({ title: "  " })).toBe("");
});

test("the preview is the last message on one line, or null", () => {
  expect(lastMessagePreviewOf({ lastMessagePreview: "Hi\nthere" })).toBe(
    "Hi there",
  );
  expect(lastMessagePreviewOf({ lastMessage: "Fallback" })).toBe("Fallback");
  expect(lastMessagePreviewOf({ lastMessagePreview: null })).toBeNull();
});
