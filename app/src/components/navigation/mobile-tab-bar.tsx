import { IconMenu2, IconMessageCirclePlus } from "@tabler/icons-react";
import { Link, useLocation } from "@tanstack/react-router";
import { type ComponentType, createContext, useContext } from "react";
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
} from "@/components/liquid-glass";
import { useSidebar } from "@/components/ui/sidebar";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { isNavigationLink, useNavigationItems } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/**
 * Where a thumb goes on a phone: one body of glass floating over the foot of the page, holding the
 * places a person comes back to and the way into the conversation list.
 *
 * Below 768px the sidebar is a sheet that starts closed, so before this the only navigation was a
 * lone toggle at the top of the screen, the far corner from the thumb.
 *
 * It stands down inside a conversation. The composer owns the foot of the screen there, and a bar
 * over it would cover the field somebody is typing in; the page's own bar keeps the way back.
 */

/** Routes whose foot belongs to a composer or to a full-screen surface. */
const COMPOSER_ROUTES = /^\/(channel|group|start|s|browser|bot)(\/|$)/;

/** The primary destinations the bar has room for, in the sidebar's order. */
const TAB_IDS = ["bots", "routines", "connections"] as const;

type Tab = {
  key: string;
  label: string;
  to: string;
  icon: ComponentType<{ className?: string; stroke?: number }>;
  /** Home is only the home page; the others also cover the pages under them. */
  exact?: boolean;
};

const ITEM =
  "relative h-12 min-w-11 gap-1.5 px-2.5 text-muted-foreground transition-colors duration-fast ease-out aria-[current=page]:text-foreground";

/** Whether the tab bar is on screen. False outside the app's own shell: Admin and Settings have none. */
const TabBarVisible = createContext(false);

/**
 * Wraps the shell that draws {@link MobileTabBar} and works out, once, whether it is on screen: on
 * a phone, and not on a page whose foot belongs to a composer.
 */
export function MobileTabBarShell({ children }: { children: React.ReactNode }) {
  const { isMobile } = useSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const visible = isMobile && !COMPOSER_ROUTES.test(pathname);
  return (
    <TabBarVisible.Provider value={visible}>{children}</TabBarVisible.Provider>
  );
}

/**
 * Whether the tab bar is on screen right now. The sidebar toggle asks: the bar's last item opens
 * the same sheet, so on a phone the toggle stands down wherever the bar is drawn and comes back
 * wherever it is not (a conversation, Admin, Settings). Reads context only, so it is safe to call
 * from a component drawn outside the router.
 */
export function useMobileTabBarVisible(): boolean {
  return useContext(TabBarVisible);
}

export function MobileTabBar() {
  const { openMobile, setOpenMobile } = useSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigation = useNavigationItems();
  const theme = useGlassTheme();
  const visible = useMobileTabBarVisible();

  if (!visible) return null;

  const links = navigation.filter(isNavigationLink);
  const tabs: Tab[] = [
    {
      key: "home",
      label: "New",
      to: "/",
      icon: IconMessageCirclePlus,
      exact: true,
    },
    ...TAB_IDS.flatMap((id) => {
      const item = links.find((link) => link.id === id);
      return item
        ? [{ key: item.id, label: item.label, to: item.to, icon: item.icon }]
        : [];
    }),
  ];

  return (
    <nav
      aria-label="Main"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]"
      data-slot="mobile-tab-bar"
    >
      <GlassButtonGroup
        aria-label="Main"
        className="pointer-events-auto max-w-full bg-(--glass-float-fill) shadow-(--glass-shadow-3)"
        key={theme}
        material="tinted"
        size="lg"
      >
        {tabs.map((tab) => {
          const active = tab.exact
            ? pathname === tab.to
            : pathname === tab.to || pathname.startsWith(`${tab.to}/`);
          return (
            <GlassButtonGroupItem asChild key={tab.key}>
              <Link
                aria-current={active ? "page" : undefined}
                aria-label={tab.label}
                className={cn(ITEM, active && "bg-surface-selected px-3.5")}
                to={tab.to}
              >
                <tab.icon className="size-5" stroke={1.75} />
                {/* The place you are in says its name; the others stay icons, so five fit a phone. */}
                {active ? (
                  <span className="font-medium text-sm">{tab.label}</span>
                ) : null}
              </Link>
            </GlassButtonGroupItem>
          );
        })}
        <GlassButtonGroupItem
          aria-expanded={openMobile}
          aria-label="Conversations and menu"
          className={ITEM}
          onClick={() => setOpenMobile(true)}
        >
          <IconMenu2 className="size-5" stroke={1.75} />
        </GlassButtonGroupItem>
      </GlassButtonGroup>
    </nav>
  );
}
