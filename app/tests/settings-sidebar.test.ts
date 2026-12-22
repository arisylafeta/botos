import { describe, expect, test } from "bun:test";
import {
  SETTINGS_GROUPS,
  SETTINGS_SIDEBAR_ITEMS,
  settingsSidebarItems,
} from "../src/components/settings/settings-sidebar";

describe("settings sidebar", () => {
  test("groups entries into Account, AI & Bots, and Workspace in that order", () => {
    expect(SETTINGS_GROUPS.map((group) => group.label)).toEqual([
      "Account",
      "AI & Bots",
      "Workspace",
    ]);
    const order = SETTINGS_GROUPS.map((group) => group.id);
    const groups = SETTINGS_SIDEBAR_ITEMS.map((item) =>
      order.indexOf(item.group),
    );
    expect(groups).toEqual([...groups].sort((a, b) => a - b));
  });

  test("includes AI & Models, Computer, Approvals, and Activity & Audit under AI & Bots", () => {
    const aiAndBots = SETTINGS_SIDEBAR_ITEMS.filter(
      (item) => item.group === "ai-and-bots",
    );
    expect(aiAndBots.map((item) => item.title)).toEqual([
      "AI & Models",
      "Computer",
      "Approvals",
      "Activity & Audit",
    ]);
    expect(
      aiAndBots.find((item) => item.title === "Computer")?.linkOptions,
    ).toEqual({ to: "/settings/computer" });
  });

  test("hides Workspace entries from non-admins and shows them to admins", () => {
    const memberTitles = settingsSidebarItems("team", { isAdmin: false }).map(
      (item) => item.title,
    );
    expect(memberTitles).not.toContain("People");
    expect(memberTitles).not.toContain("Boundaries & Permissions");
    expect(memberTitles).not.toContain("Identity Providers");
    expect(memberTitles).not.toContain("Setup");
    expect(memberTitles).not.toContain("Activity & Audit");

    const adminTitles = settingsSidebarItems("team", {
      isAdmin: true,
      canSetUp: true,
    }).map((item) => item.title);
    expect(adminTitles).toContain("People");
    expect(adminTitles).toContain("Boundaries & Permissions");
    expect(adminTitles).toContain("Identity Providers");
    expect(adminTitles).toContain("Setup");
    expect(adminTitles).toContain("Activity & Audit");
  });

  test("removes dead slop entries (API keys, Components gallery, UI kit)", () => {
    const titles = SETTINGS_SIDEBAR_ITEMS.map((item) => item.title);
    for (const removed of [
      "API keys",
      "Components gallery",
      "UI kit",
      "Browsers",
      "This computer",
      "Routines",
      "Memory",
      "Skills",
      "Learning",
    ]) {
      expect(titles).not.toContain(removed);
    }
  });
});
