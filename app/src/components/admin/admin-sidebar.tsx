import { IconArrowLeft, IconLayoutDashboard } from "@tabler/icons-react";
import { Link, type LinkOptions } from "@tanstack/react-router";
import type * as React from "react";
import {
  ADMIN_SECTIONS,
  type AdminEntry,
} from "@/components/admin/admin-sections";
import {
  RAIL_ACTIVE,
  RAIL_GROUP,
  RAIL_GROUP_LABEL,
  RAIL_HEADER,
  RAIL_ICON,
  RAIL_ICON_STROKE,
  RAIL_MENU,
  RAIL_ROW,
} from "@/components/layout/rail-styles";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";

const appLinkOptions = { to: "/" } satisfies LinkOptions;
const adminLinkOptions = { to: "/admin" } satisfies LinkOptions;

/** The page you are on: the selected fill and its mark at full strength. Shared with Settings. */
const ACTIVE = { className: RAIL_ACTIVE };

type RailItem = Pick<AdminEntry, "icon" | "linkOptions" | "title"> & {
  exact?: boolean;
};

/**
 * The rail's blocks: each group of several pages under its heading, and every run of one-page
 * groups (Overview and Routines, Activity and Vault) as one list without a heading. A group of one
 * page is that page: a heading above it would say its name twice (Routines, then Routines). Drawn
 * as one list, a run keeps the 2px rhythm of the rows inside a group, where a group per page put
 * 8px between them and the rail looked unevenly spaced.
 */
function adminBlocks(): { title?: string; items: RailItem[] }[] {
  const overview: RailItem = {
    exact: true,
    icon: IconLayoutDashboard,
    linkOptions: adminLinkOptions,
    title: "Overview",
  };
  const blocks: { title?: string; items: RailItem[] }[] = [
    { items: [overview] },
  ];
  for (const group of ADMIN_SECTIONS) {
    const last = blocks.at(-1);
    if (group.items.length > 1) {
      blocks.push({ title: group.title, items: [...group.items] });
    } else if (last && !last.title) {
      last.items.push(...group.items);
    } else {
      blocks.push({ items: [...group.items] });
    }
  }
  return blocks;
}

const ADMIN_RAIL = adminBlocks();

/**
 * Admin's rail: Overview, then the same groups, in the same order, as the overview page. Both draw
 * `ADMIN_SECTIONS`, because the grouping is the only navigation help this screen offers, and two
 * orderings of the same links is worse than either one.
 */
export function AdminSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  return (
    <Sidebar variant="sidebar" {...props}>
      {/*
       * The same compact header as Settings' rail (`rail-styles.ts`), so the nav list starts at
       * the same height in both and the rail does not shift on the way between them.
       */}
      <SidebarHeader className={RAIL_HEADER}>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              className={RAIL_ROW}
              render={(props) => (
                <Link {...appLinkOptions} {...props}>
                  <IconArrowLeft
                    className={RAIL_ICON}
                    stroke={RAIL_ICON_STROKE}
                  />
                  Back to app
                </Link>
              )}
            />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {ADMIN_RAIL.map((block) => (
          <SidebarGroup className={RAIL_GROUP} key={block.items[0]?.title}>
            {block.title ? (
              <SidebarGroupLabel className={RAIL_GROUP_LABEL}>
                {block.title}
              </SidebarGroupLabel>
            ) : null}
            <SidebarMenu className={RAIL_MENU}>
              {block.items.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton
                    className={RAIL_ROW}
                    render={(props) => (
                      <Link
                        {...item.linkOptions}
                        /*
                         * Overview is exact: /admin is a prefix of every other route here and
                         * would otherwise light up on all of them.
                         */
                        activeOptions={item.exact ? { exact: true } : undefined}
                        activeProps={ACTIVE}
                        {...props}
                      >
                        <item.icon
                          className={RAIL_ICON}
                          stroke={RAIL_ICON_STROKE}
                        />
                        {item.title}
                      </Link>
                    )}
                  />
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
}
