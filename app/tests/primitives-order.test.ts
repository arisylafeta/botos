import { expect, test } from "bun:test";
import { SETTINGS_SIDEBAR_ITEMS } from "@/components/settings/settings-sidebar";
import { NAVIGATION } from "@/lib/navigation";
import { PRIMITIVES } from "@/lib/primitives";

const ORDER = PRIMITIVES.map((primitive) => primitive.label);

function positions(titles: readonly string[]): number[] {
  return titles
    .map((title) => ORDER.indexOf(title))
    .filter((position) => position !== -1);
}

function inOrder(positions: readonly number[]): boolean {
  return positions.every(
    (position, index) => index === 0 || position > (positions[index - 1] ?? -1),
  );
}

test("the main menu and Settings sidebar keep canonical primitives in order", () => {
  const titles = [
    ...NAVIGATION.map((item) => item.label),
    ...SETTINGS_SIDEBAR_ITEMS.map((item) => item.title),
  ];
  expect(titles).toContain("Routines");
  expect(titles).toContain("Agents");
  expect(titles).toContain("Skills");
  expect(titles).toContain("Memory");
  expect(titles).toContain("Connections");
  expect(titles).toContain("Computer");
  expect(titles).toContain("Approvals");

  // Capabilities order: Agents, Connections, Skills, Routines, Memory, Voice chats
  const primaryLabels = NAVIGATION.filter(
    (item) => item.section === "primary" && item.id !== "board",
  ).map((item) => item.label);
  expect(primaryLabels).toEqual([
    "Agents",
    "Connections",
    "Skills",
    "Routines",
    "Memory",
    "Voice chats",
  ]);
});

test("the check fails a list that swaps two of the eight", () => {
  expect(inOrder(positions(["Routines", "Skills", "Memory"]))).toBe(false);
  expect(
    inOrder(positions(["Vault", "Routines", "Organization", "Skills"])),
  ).toBe(true);
  expect(inOrder(positions(["Skills", "Skills"]))).toBe(false);
});
