import { IconMenu2, IconMessageCirclePlus } from "@tabler/icons-react";
import { Link, useLocation } from "@tanstack/react-router";
import { type ComponentType, createContext, useContext } from "react";
import { useSidebar } from "@/components/ui/sidebar";
import { useNavigationItems } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/**
 * Where a thumb goes on a phone: one capsule floating over the foot of the page, holding the
 * places a person comes back to and the way into the conversation list.
 *
 * Below 768px the sidebar is a sheet that starts closed, so before this the only navigation was a
 * lone toggle at the top of the screen, the far corner from the thumb.
 *
 * It stands down inside a conversation. The composer owns the foot of the screen there, and a bar
 * over it would cover the field somebody is typing in; the page's own bar keeps the way back.
 *
 * WHY THIS IS CSS AND NOT THE KIT'S GLASS. The plan drew it as a `GlassButtonGroup`, and it was
 * built that way first. Measured (tools/liquid/motion.ts, `mobile-nav`): with the WebGL group
 * fixed over the page, opening the sidebar sheet ran at 20fps with 14 long tasks of up to 210ms,
 * because the glass redraws itself whenever the page under it changes, and something always
 * changes under a bar that floats over a scroller. The same capsule as a `.liquid-float` runs at
 * 60fps with none. A bar that is on screen for the whole session is the wrong place to spend the
 * glass budget (PLAN §2), so the kit's glass stays on the things a hand presses once.
 */

/** Routes whose foot belongs to a composer. */
const COMPOSER_ROUTES = /^\/(channel|group|start|s|bot)(\/|$)/;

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
  "inline-flex h-11 min-w-11 shrink-0 touch-manipulation select-none items-center justify-center gap-1.5 rounded-full px-2.5 text-muted-foreground outline-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] transition-[background-color,color,scale] duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.94] active:bg-surface-pressed active:duration-instant motion-reduce:scale-100!";

/**
 * Whether the tab bar is on screen. False outside a shell that draws it. The app, Admin and
 * Settings all do, so a phone has one header and one bar everywhere: the page's title at the top,
 * and this capsule at the foot, whose last item opens that shell's own sidebar (the conversations
 * and the menu in the app, the Admin or Settings sections there).
 */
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
 * wherever it is not (a conversation). Reads context only, so it is safe to call from a component
 * drawn outside the router.
 */
export function useMobileTabBarVisible(): boolean {
  return useContext(TabBarVisible);
}

export function MobileTabBar() {
  const { openMobile, setOpenMobile } = useSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigation = useNavigationItems();
  const visible = useMobileTabBarVisible();

  if (!visible) return null;

  // What the last item opens: the conversations and the menu in the app, a section list elsewhere.
  const label = pathname.startsWith("/admin")
    ? "Admin sections"
    : pathname.startsWith("/settings")
      ? "Settings sections"
      : "Conversations and menu";

  const tabs: Tab[] = [
    {
      key: "home",
      label: "New",
      to: "/",
      icon: IconMessageCirclePlus,
      exact: true,
    },
    ...TAB_IDS.flatMap((id) => {
      const item = navigation.find((link) => link.id === id);
      return item
        ? [{ key: item.id, label: item.label, to: item.to, icon: item.icon }]
        : [];
    }),
  ];

  /*
   * One tab is always the place you are in. A page none of the first four covers (Skills, Memory,
   * Admin, Settings, a Bot's own pages under them) lives behind the last item, so that one is.
   */
  const current = tabs.find((tab) =>
    tab.exact
      ? pathname === tab.to
      : pathname === tab.to || pathname.startsWith(`${tab.to}/`),
  );

  return (
    <nav
      aria-label="Main"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]"
      data-slot="mobile-tab-bar"
    >
      <div className="liquid-float pointer-events-auto flex max-w-full items-center gap-0.5 rounded-full p-1">
        {tabs.map((tab) => {
          const active = tab === current;
          return (
            <Link
              aria-current={active ? "page" : undefined}
              aria-label={tab.label}
              className={cn(
                ITEM,
                active && "bg-surface-selected px-3.5 text-foreground",
              )}
              key={tab.key}
              to={tab.to}
            >
              <tab.icon className="size-5" stroke={1.75} />
              {/* The place you are in says its name; the others stay icons, so five fit a phone. */}
              {active ? (
                <span className="font-medium text-sm">{tab.label}</span>
              ) : null}
            </Link>
          );
        })}
        <button
          aria-current={current ? undefined : "page"}
          aria-expanded={openMobile}
          // The name starts with the word on screen, when there is one.
          aria-label={current ? label : `More: ${label}`}
          className={cn(
            ITEM,
            !current && "bg-surface-selected px-3.5 text-foreground",
          )}
          onClick={() => setOpenMobile(true)}
          type="button"
        >
          <IconMenu2 className="size-5" stroke={1.75} />
          {current ? null : <span className="font-medium text-sm">More</span>}
        </button>
      </div>
    </nav>
  );
}
