import { IconArrowLeft, IconLayoutDashboard } from "@tabler/icons-react";
import { Link, type LinkOptions } from "@tanstack/react-router";
import type * as React from "react";
import { ADMIN_SECTIONS } from "@/components/admin/admin-sections";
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

/**
 * Admin's rail: Overview, then the same groups, in the same order, as the overview page. Both draw
 * `ADMIN_SECTIONS`, because the grouping is the only navigation help this screen offers, and two
 * orderings of the same links is worse than either one.
 */
export function AdminSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  return (
    <Sidebar variant="inset" {...props}>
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
        <SidebarGroup className="py-1">
          <SidebarMenu>
            <SidebarMenuItem>
              {/*
               * `activeOptions.exact`, because /admin is a prefix of every other route here and
               * would otherwise light up on all of them.
               */}
              <SidebarMenuButton
                render={(props) => (
                  <Link
                    {...adminLinkOptions}
                    activeOptions={{ exact: true }}
                    activeProps={ACTIVE}
                    {...props}
                  >
                    <IconLayoutDashboard
                      className="mr-2 text-muted-foreground"
                      stroke={1.75}
                    />
                    Overview
                  </Link>
                )}
              />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
        {ADMIN_SECTIONS.map((group) => (
          <SidebarGroup
            /*
             * A group of one page is that page: a heading above it would say its name twice
             * (Routines, then Routines). It sits as a row of its own at the same rhythm, so the
             * headings left are the ones that gather something.
             */
            className={group.items.length > 1 ? "pt-3 pb-1" : "py-1"}
            key={group.title}
          >
            {group.items.length > 1 ? (
              <SidebarGroupLabel>{group.title}</SidebarGroupLabel>
            ) : null}
            <SidebarMenu className="gap-0.5">
              {group.items.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton
                    render={(props) => (
                      <Link
                        {...item.linkOptions}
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
