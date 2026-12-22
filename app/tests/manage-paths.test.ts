import { describe, expect, test } from "bun:test";
import { managePaths } from "@/lib/manage-paths";

/** The address a link goes to: its route with the params put in. */
function href(link: { to: string; params?: Record<string, string> }): string {
  return Object.entries(link.params ?? {}).reduce(
    (path, [name, value]) => path.replace(`$${name}`, value),
    link.to,
  );
}

describe("where the pages a person manages live", () => {
  test("in the team edition, unified canonical routes under Connections, Skills and Settings", () => {
    const paths = managePaths("team");
    expect(href(paths.plugins())).toBe("/connections");
    expect(href(paths.plugin("notion"))).toBe("/connections/notion");
    expect(href(paths.pluginTool("notion", "search"))).toBe(
      "/connections/notion/tools/search",
    );
    expect(href(paths.pluginBot("notion", "bot-1"))).toBe(
      "/connections/notion/bots/bot-1",
    );
    expect(href(paths.brokerDirectory("composio"))).toBe(
      "/connections/browse/composio",
    );
    expect(href(paths.brokerDirectory("arcade"))).toBe(
      "/connections/browse/arcade",
    );
    expect(paths.pluginsLabel).toBe("Connections");
    expect(href(paths.skills())).toBe("/skills");
    expect(href(paths.newSkill())).toBe("/skills/new");
    expect(href(paths.skill("triage"))).toBe("/skills/triage");
    expect(href(paths.credentials())).toBe("/settings/vault");
    expect(href(paths.newCredential())).toBe("/settings/vault/new");
    expect(href(paths.computers())).toBe("/settings/computer");
    expect(href(paths.audit())).toBe("/settings/activity");
  });

  test("in the personal edition, apps under Connections, skills under Skills and the rest under Settings", () => {
    const paths = managePaths("personal");
    expect(href(paths.plugins())).toBe("/connections");
    expect(href(paths.plugin("notion"))).toBe("/connections/notion");
    expect(href(paths.pluginTool("notion", "search"))).toBe(
      "/connections/notion",
    );
    expect(href(paths.pluginBot("notion", "bot-1"))).toBe(
      "/connections/notion",
    );
    expect(href(paths.brokerDirectory("composio"))).toBe(
      "/connections/browse/composio",
    );
    expect(href(paths.brokerDirectory("arcade"))).toBe(
      "/connections/browse/arcade",
    );
    expect(paths.pluginsLabel).toBe("Connections");
    expect(href(paths.skills())).toBe("/skills");
    expect(href(paths.newSkill())).toBe("/skills/new");
    expect(href(paths.skill("triage"))).toBe("/skills/triage");
    expect(href(paths.credentials())).toBe("/settings/vault");
    expect(href(paths.newCredential())).toBe("/settings/vault/new");
    expect(href(paths.computers())).toBe("/settings/computer");
    expect(href(paths.audit())).toBe("/settings/activity");
  });
});
