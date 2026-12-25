import { describe, expect, test } from "bun:test";
import { NAVIGATION, navigationFor } from "@/lib/navigation";

describe("unified navigation registry", () => {
  test("exposes canonical Capabilities and Settings without dead 501 stubs", () => {
    const ids = NAVIGATION.map((item) => item.id);
    expect(ids).toEqual([
      "board",
      "voice-chats",
      "routines",
      "background-agents",
      "connections",
      "skills",
      "memory",
      "browser",
      "settings",
    ]);
    expect(NAVIGATION.map((item) => item.to)).toEqual([
      "/board",
      "/voice-chats",
      "/routines",
      "/background-agents",
      "/connections",
      "/skills",
      "/memory",
      "/browser",
      "/settings",
    ]);
  });

  test("returns the same canonical navigation regardless of edition or role", () => {
    expect(navigationFor("member", "personal")).toEqual(NAVIGATION);
    expect(navigationFor("admin", "team")).toEqual(NAVIGATION);
    expect(navigationFor("member", "team")).toEqual(NAVIGATION);
  });
});
