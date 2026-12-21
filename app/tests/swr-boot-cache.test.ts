/**
 * The SWR boot cache keeps conversations' own reads (`channels/detail`) so a reload of a
 * conversation draws its chat at once: only the five most recently read, only their metadata, and
 * gone with everything else when the cache is cleared.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  clearSwrBootCache,
  hydrateSwrBootCache,
  SWR_BOOT_CACHE_MAX_CHANNEL_DETAILS,
  saveSwrBootCache,
} from "@/query-client";

const KEY = "botos.swr-cache.v1";
const store = new Map<string, string>();
const originalStorage = globalThis.localStorage;

beforeAll(() => {
  globalThis.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
  setCurrentOrganization("org-1");
});
afterEach(() => {
  store.clear();
});
afterAll(() => {
  setCurrentOrganization(undefined);
  globalThis.localStorage = originalStorage;
});

function channel(id: string) {
  return {
    id,
    name: `Conversation ${id}`,
    agentIds: ["bot-1"],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: "2026-12-20T10:00:00.000Z",
    work: [
      {
        kind: "handoff",
        key: "k",
        botId: "bot-2",
        botName: null,
        since: "2026-12-20T10:00:00.000Z",
      },
    ],
    // Anything the server might add beyond the metadata must not be persisted.
    messages: [{ role: "user", content: "secret words" }],
  };
}

function saved(): { queryKey: unknown[]; data: unknown }[] {
  const raw = store.get(KEY);
  if (!raw) throw new Error("Nothing was saved");
  return JSON.parse(raw).entries;
}

test("keeps only the five most recently read conversations, as metadata", () => {
  const client = new QueryClient();
  for (let index = 1; index <= 7; index += 1) {
    client.setQueryData(
      ["channels", "detail", `c${index}`],
      channel(`c${index}`),
      {
        updatedAt: index * 1000,
      },
    );
  }
  client.setQueryData(["agents", "list"], [{ id: "bot-1" }]);
  saveSwrBootCache(client);

  const details = saved().filter(
    (entry) =>
      entry.queryKey[0] === "channels" && entry.queryKey[1] === "detail",
  );
  expect(details).toHaveLength(SWR_BOOT_CACHE_MAX_CHANNEL_DETAILS);
  expect(details.map((entry) => entry.queryKey[2])).toEqual([
    "c7",
    "c6",
    "c5",
    "c4",
    "c3",
  ]);
  expect(details[0]?.data).toEqual({
    id: "c7",
    name: "Conversation c7",
    agentIds: ["bot-1"],
    threadId: "thread-c7",
    active: true,
    lastMessageAt: "2026-12-20T10:00:00.000Z",
  });
  expect(store.get(KEY)).not.toContain("secret words");
  expect(saved().some((entry) => entry.queryKey[0] === "agents")).toBe(true);
});

test("a later boot draws the saved conversation at once, and a clear forgets it", () => {
  const first = new QueryClient();
  first.setQueryData(["channels", "detail", "c1"], channel("c1"));
  saveSwrBootCache(first);

  const next = new QueryClient();
  hydrateSwrBootCache(next);
  expect(next.getQueryData(["channels", "detail", "c1"])).toMatchObject({
    id: "c1",
    threadId: "thread-c1",
  });
  // Stale from the start, so it is read again as soon as it is used.
  expect(next.getQueryState(["channels", "detail", "c1"])?.dataUpdatedAt).toBe(
    0,
  );

  clearSwrBootCache();
  const afterClear = new QueryClient();
  hydrateSwrBootCache(afterClear);
  expect(afterClear.getQueryData(["channels", "detail", "c1"])).toBeUndefined();
});

test("switching organization forgets the saved conversations", () => {
  const first = new QueryClient();
  first.setQueryData(["channels", "detail", "c1"], channel("c1"));
  saveSwrBootCache(first);

  setCurrentOrganization("org-2");
  try {
    const next = new QueryClient();
    hydrateSwrBootCache(next);
    expect(next.getQueryData(["channels", "detail", "c1"])).toBeUndefined();
  } finally {
    setCurrentOrganization("org-1");
  }
});
