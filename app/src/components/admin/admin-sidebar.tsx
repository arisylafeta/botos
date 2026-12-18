import { IconArrowLeft, IconLayoutDashboard } from "@tabler/icons-react";
import { Link, type LinkOptions } from "@tanstack/react-router";
import type * as React from "react";
import {
  ADMIN_SECTIONS,
  type AdminEntry,
} from "@/components/admin/admin-sections";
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

/** The page you are on: the selected fill, a heavier name and its mark at full strength. */
const ACTIVE = {
  className:
    "bg-[var(--surface-selected,var(--sidebar-accent))] font-medium text-sidebar-accent-foreground [&_svg]:text-foreground",
};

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
       * Pinned to the same height as the app sidebar's header. Left to itself this one is 60px
       * against the app's 45px — `p-2` around a `size="lg"` button rather than a fixed height — so
       * the nav list started lower here and the sidebar appeared to shift on the way into Admin.
       *
       * The button takes its default height rather than `h-full`. `h-full` resolves against the
       * parent, which in the app sidebar is a flex row holding a second control and here is not, so
       * the same class produces two different heights.
       */}
      <SidebarHeader className="h-12 p-2">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              render={(props) => (
                <Link {...appLinkOptions} {...props}>
                  <IconArrowLeft
                    className="mr-2 text-muted-foreground"
                    stroke={1.75}
                  />
                  Back to app
                </Link>
              )}
            />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent className="gap-0 pb-2">
        {ADMIN_RAIL.map((block) => (
          <SidebarGroup
            className={block.title ? "pt-3 pb-1" : "py-1"}
            key={block.items[0]?.title}
          >
            {block.title ? (
              <SidebarGroupLabel>{block.title}</SidebarGroupLabel>
            ) : null}
            <SidebarMenu className="gap-0.5">
              {block.items.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton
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
                          className="mr-2 text-muted-foreground"
                          stroke={1.75}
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
