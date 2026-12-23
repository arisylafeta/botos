import { describe, expect, test } from "bun:test";
import { resolvePageSkeletonKind } from "./route-pending";

describe("resolvePageSkeletonKind", () => {
  test("maps every primary workspace and settings route to its tailored skeleton", () => {
    expect(resolvePageSkeletonKind("/")).toBe("channel");
    expect(resolvePageSkeletonKind("/bot")).toBe("channel");
    expect(resolvePageSkeletonKind("/channel/ch_123")).toBe("channel");
    expect(resolvePageSkeletonKind("/group/grp_123")).toBe("channel");
    expect(resolvePageSkeletonKind("/bots")).toBe("channel");
    expect(resolvePageSkeletonKind("/bots/")).toBe("channel");
    expect(resolvePageSkeletonKind("/bots/general-assistant")).toBe(
      "bot-profile",
    );
    expect(resolvePageSkeletonKind("/bots/general-assistant/skills")).toBe(
      "subpage",
    );
    expect(resolvePageSkeletonKind("/routines")).toBe("routines");
    expect(resolvePageSkeletonKind("/routines/new")).toBe("subpage");
    expect(resolvePageSkeletonKind("/skills")).toBe("skills");
    expect(resolvePageSkeletonKind("/connections")).toBe("connections");
    expect(resolvePageSkeletonKind("/memory")).toBe("memory");
    expect(resolvePageSkeletonKind("/voice-chats")).toBe("voice-chats");
    expect(resolvePageSkeletonKind("/browser")).toBe("browser");
    expect(resolvePageSkeletonKind("/settings")).toBe("settings-general");
    expect(resolvePageSkeletonKind("/settings/models")).toBe("settings-models");
    expect(resolvePageSkeletonKind("/settings/activity")).toBe(
      "settings-activity",
    );
    expect(resolvePageSkeletonKind("/settings/people")).toBe("settings-people");
    expect(resolvePageSkeletonKind("/settings/boundaries")).toBe(
      "settings-tabs",
    );
    expect(resolvePageSkeletonKind("/settings/permissions")).toBe(
      "settings-tabs",
    );
    expect(resolvePageSkeletonKind("/settings/vault")).toBe("settings-list");
    expect(resolvePageSkeletonKind("/settings/vault/new")).toBe("subpage");
  });
});
