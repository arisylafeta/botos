import {
  IconArrowLeft,
  IconBell,
  IconBrain,
  IconBuildingBank,
  IconListCheck,
  IconSettings,
  IconShieldCheck,
  IconUsers,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions, useLocation } from "@tanstack/react-router";
import type * as React from "react";
import {
  RAIL_ACTIVE,
  RAIL_BADGE,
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
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@/components/ui/sidebar";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { primitive, VAULT } from "@/lib/primitives";
import { mayOpenSetup, setupChecklistQueryOptions } from "@/lib/setup/queries";
import { cn } from "@/lib/utils";

const appLinkOptions = { to: "/" } satisfies LinkOptions;

export type SettingsGroup = "account" | "ai-and-bots" | "workspace";

/** The unified sidebar's three groups, in order, and what each is called. */
export const SETTINGS_GROUPS: readonly { id: SettingsGroup; label: string }[] =
  [
    { id: "account", label: "Account" },
    { id: "ai-and-bots", label: "AI & Bots" },
    { id: "workspace", label: "Workspace" },
  ];

type SettingsSidebarItem = {
  group: SettingsGroup;
  /** Whether this entry lights only on its own exact route. */
  exact?: boolean;
  /** Additional route prefixes that keep this item active (e.g. Permissions under Boundaries & Permissions). */
  matchPrefixes?: readonly string[];
  icon: React.ComponentType<{ className?: string; stroke?: number }>;
  linkOptions: LinkOptions;
  title: string;
  adminOnly?: boolean;
  personalOrAdmin?: boolean;
  setup?: boolean;
};

export const SETTINGS_SIDEBAR_ITEMS: SettingsSidebarItem[] = [
  // Account
  {
    group: "account",
    title: "General",
    icon: IconSettings,
    exact: true,
    linkOptions: { to: "/settings" },
  },
  {
    group: "account",
    title: "Notifications",
    icon: IconBell,
    linkOptions: { to: "/settings/notifications" },
  },
  {
    group: "account",
    title: VAULT.label,
    icon: VAULT.icon,
    linkOptions: { to: "/settings/vault" },
  },
  // AI & Bots
  {
    group: "ai-and-bots",
    title: "AI & Models",
    icon: IconBrain,
    linkOptions: { to: "/settings/models" },
  },
  {
    group: "ai-and-bots",
    title: primitive("computer").label,
    icon: primitive("computer").icon,
    linkOptions: { to: "/settings/computer" },
  },
  {
    group: "ai-and-bots",
    title: primitive("approvals").label,
    icon: primitive("approvals").icon,
    linkOptions: { to: "/settings/approvals" },
  },
  {
    group: "ai-and-bots",
    title: "Activity & Audit",
    icon: primitive("activity").icon,
    personalOrAdmin: true,
    linkOptions: { to: "/settings/activity" },
  },
  // Workspace (admins only)
  {
    group: "workspace",
    title: "People",
    icon: IconUsers,
    adminOnly: true,
    linkOptions: { to: "/settings/people" },
  },
  {
    group: "workspace",
    title: "Boundaries & Permissions",
    icon: IconShieldCheck,
    adminOnly: true,
    matchPrefixes: ["/settings/boundaries", "/settings/permissions"],
    linkOptions: { to: "/settings/boundaries" },
  },
  {
    group: "workspace",
    title: "Identity Providers",
    icon: IconBuildingBank,
    adminOnly: true,
    linkOptions: { to: "/settings/sso" },
  },
  {
    group: "workspace",
    title: "Setup",
    icon: IconListCheck,
    adminOnly: true,
    setup: true,
    linkOptions: { to: "/settings/setup" },
  },
];

/** The entries visible for this edition and role. */
export function settingsSidebarItems(
  edition: "team" | "personal",
  options: { isAdmin?: boolean; canSetUp?: boolean } = {},
): SettingsSidebarItem[] {
  const isAdmin = options.isAdmin ?? false;
  const canSetUp = options.canSetUp ?? isAdmin;
  return SETTINGS_SIDEBAR_ITEMS.filter((item) => {
    if (item.adminOnly && !isAdmin) return false;
    if (item.setup && !canSetUp) return false;
    if (item.personalOrAdmin && edition !== "personal" && !isAdmin) {
      return false;
    }
    return true;
  });
}

export function SettingsSidebar({
  ...props
}: React.ComponentProps<typeof Sidebar>) {
  const user = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const pathname = useLocation({ select: (location) => location.pathname });
  const isAdmin = isOrganizationAdmin(user?.role);
  const canSetUp = mayOpenSetup(user, capabilities);
  const checklist = useQuery({
    ...setupChecklistQueryOptions(),
    enabled: canSetUp,
  }).data;
  const toFix =
    checklist?.audience === "admin"
      ? checklist.rows.filter(
          (row) => row.status === "needs_setup" && row.fix !== null,
        ).length
      : 0;
  const items = settingsSidebarItems(capabilities?.edition ?? "team", {
    isAdmin,
    canSetUp,
  });

  return (
    <Sidebar variant="sidebar" {...props}>
      <SidebarHeader
        className={cn(
          RAIL_HEADER,
          "flex shrink-0 flex-row items-center py-0 md:h-14",
        )}
      >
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
                  Back to Supabots
                </Link>
              )}
            />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {SETTINGS_GROUPS.map((group) => {
          const entries = items.filter((option) => option.group === group.id);
          if (entries.length === 0) return null;
          return (
            <SidebarGroup className={RAIL_GROUP} key={group.id}>
              <SidebarGroupLabel className={RAIL_GROUP_LABEL}>
                {group.label}
              </SidebarGroupLabel>
              <SidebarMenu className={RAIL_MENU}>
                {entries.map((option) => (
                  <SidebarMenuItem key={option.title}>
                    <SidebarMenuButton
                      className={RAIL_ROW}
                      render={(linkRenderProps) => {
                        const isPrefixMatch =
                          option.matchPrefixes?.some(
                            (prefix) =>
                              pathname === prefix ||
                              pathname.startsWith(`${prefix}/`),
                          ) ?? false;
                        return (
                          <Link
                            {...option.linkOptions}
                            activeOptions={{ exact: option.exact ?? false }}
                            activeProps={{ className: RAIL_ACTIVE }}
                            {...linkRenderProps}
                            className={
                              isPrefixMatch
                                ? `${linkRenderProps.className ?? ""} ${RAIL_ACTIVE}`
                                : linkRenderProps.className
                            }
                          >
                            <option.icon
                              className={RAIL_ICON}
                              stroke={RAIL_ICON_STROKE}
                            />
                            {option.title}
                            {option.setup && toFix > 0 ? (
                              <span className="sr-only">
                                , {toFix} {toFix === 1 ? "needs" : "need"} setup
                              </span>
                            ) : null}
                          </Link>
                        );
                      }}
                    />
                    {option.setup && toFix > 0 ? (
                      <SidebarMenuBadge
                        aria-hidden="true"
                        className={RAIL_BADGE}
                      >
                        {toFix}
                      </SidebarMenuBadge>
                    ) : null}
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroup>
          );
        })}
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
}
