import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  aliasesOfItem,
  ChannelSectionMenu,
  type RosterItem,
  sectionOfItem,
} from "../src/components/app-sidebar/app-sidebar";
import type { ChannelSummary } from "../src/lib/channels/queries";
import {
  botItemKey,
  type SidebarSection,
  withItemInSection,
} from "../src/lib/settings/sidebar-sections";
import { settleReactWork } from "./settle-react-work";

/**
 * FILING SIDEBAR ROWS IN SECTIONS, BY MENU AND BY DRAG.
 *
 * The hover folder used to put "Move to section" straight in the menu's popup. That is Base UI's
 * `Menu.GroupLabel`, which throws error #31 outside a `Menu.Group`, so opening the folder crashed the
 * sidebar. Bots are filed by `bot:<agentId>`, so one nobody has talked to yet can be filed too and
 * stays filed once its conversation exists; one filed by its conversation id still counts.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const SECTIONS: SidebarSection[] = [
  { id: "work", name: "Work", channelIds: ["c1", botItemKey("a")] },
  { id: "home", name: "Home", channelIds: ["g1"] },
];

function channel(id: string, agentIds: string[]): ChannelSummary {
  return {
    id,
    name: id,
    agentIds,
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
}

test("moving an item puts it at the end of its new section and nowhere else", () => {
  const next = withItemInSection(SECTIONS, "c1", "home");
  expect(next.map((section) => section.channelIds)).toEqual([
    [botItemKey("a")],
    ["g1", "c1"],
  ]);
});

test("unfiling takes the item and its aliases out of every section", () => {
  const next = withItemInSection(SECTIONS, botItemKey("b"), null, ["c1"]);
  expect(next.map((section) => section.channelIds)).toEqual([
    [botItemKey("a")],
    ["g1"],
  ]);
});

test("a Bot is found in its section by its own key or by its older conversation key", () => {
  const filed = new Map([
    [botItemKey("a"), "work"],
    ["c9", "home"],
  ]);
  const untalked: RosterItem = {
    kind: "bot",
    key: botItemKey("a"),
    agentId: "a",
    name: "Ada",
  };
  const talkedLegacy: RosterItem = {
    kind: "bot",
    key: botItemKey("z"),
    agentId: "z",
    name: "Zed",
    channel: channel("c9", ["z"]),
  };
  const group: RosterItem = {
    kind: "group",
    key: "c9",
    channel: channel("c9", ["x", "y"]),
  };
  expect(sectionOfItem(untalked, filed)).toBe("work");
  expect(sectionOfItem(talkedLegacy, filed)).toBe("home");
  expect(sectionOfItem(group, filed)).toBe("home");
  expect(aliasesOfItem(talkedLegacy)).toEqual(["c9"]);
  expect(aliasesOfItem(untalked)).toEqual([]);
  expect(aliasesOfItem(group)).toEqual([]);
});

test("the hover folder opens without Base UI error #31 and files the row", async () => {
  const onAssign = mock((_key: string, _section: string | null) => {});
  const view = render(
    <ChannelSectionMenu
      currentSectionId="work"
      itemKey={botItemKey("a")}
      onAssign={onAssign}
      sections={SECTIONS}
    />,
  );
  const person = userEvent.setup({ document });
  await person.click(view.getByRole("button", { name: "Move to section" }));
  expect(await view.findByText("Move to section")).toBeTruthy();
  expect(view.getByRole("menuitem", { name: "Move to Bots" })).toBeTruthy();
  await person.click(view.getByRole("menuitem", { name: "Home" }));
  expect(onAssign).toHaveBeenCalledWith(botItemKey("a"), "home");
});
