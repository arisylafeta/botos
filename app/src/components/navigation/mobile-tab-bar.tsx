import { IconMenu2, IconMessageCirclePlus } from "@tabler/icons-react";
import { Link, useLocation } from "@tanstack/react-router";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type ComponentType,
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSidebar } from "@/components/ui/sidebar";
import { useNavigationItems } from "@/lib/navigation";
import "@/components/channels/chat-liquid.css";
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

/** The primary destinations the bar has room for, with Board centered. */
const TAB_IDS = ["routines", "board", "connections", "skills"] as const;

type Tab = {
  key: string;
  label: string;
  to: string;
  icon: ComponentType<{ className?: string; stroke?: number }>;
  /** Home is only the home page; the others also cover the pages under them. */
  exact?: boolean;
};

/*
 * `isolate` so the sliding capsule (`-z-10`) sits behind the icon but inside the item. No background
 * on the item itself: the selection is the capsule, which glides; a pressed item only gives a
 * little, which `scale` does on the compositor.
 */
const ITEM =
  "relative isolate inline-flex h-11 min-w-11 shrink-0 touch-manipulation select-none items-center justify-center rounded-full px-2.5 text-muted-foreground outline-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] transition-[color,scale] duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.94] active:duration-instant motion-reduce:scale-100! data-[active]:text-foreground";

/** The capsule's glide: quick, no overshoot past the item it lands on. */
const PILL_SPRING = {
  type: "spring",
  stiffness: 480,
  damping: 34,
  mass: 0.75,
} as const;

/** The composer <-> nav morph: tactile Apple spring with a subtle settle. */
const MORPH_SPRING = {
  type: "spring",
  stiffness: 460,
  damping: 32,
  mass: 0.72,
} as const;

const INSTANT = { duration: 0 } as const;

const SCROLL_COLLAPSE_PX = 48;
const SCROLL_EXPAND_PX = 24;
const SCROLL_TOP_RESET_PX = 24;

type MobileChatDockValue = {
  isComposerRoute: boolean;
  navExpanded: boolean;
  setNavExpanded: (open: boolean) => void;
};

/**
 * Whether the tab bar is on screen. False outside a shell that draws it. The app and Settings both
 * do, so a phone has one header and one bar everywhere: the page's title at the top, and this
 * capsule at the foot, whose menu item opens that shell's own sidebar (the conversations and the
 * menu in the app, the Settings sections there).
 */
const TabBarVisible = createContext(false);

const MobileChatDockContext = createContext<MobileChatDockValue | null>(null);

/**
 * Wraps the shell that draws {@link MobileTabBar} and works out, once, whether it is on screen: on
 * a phone, and not on a page whose foot belongs to a composer. Also coordinates the in-place
 * morphing dock state on mobile composer routes.
 */
export function MobileTabBarShell({ children }: { children: React.ReactNode }) {
  const { isMobile } = useSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const isComposerRoute = COMPOSER_ROUTES.test(pathname);
  const visible = isMobile && !isComposerRoute;
  const [navExpanded, setNavExpanded] = useState(false);

  const prevPathnameRef = useRef(pathname);
  useEffect(() => {
    if (prevPathnameRef.current !== pathname) {
      prevPathnameRef.current = pathname;
      setNavExpanded(false);
    }
  }, [pathname]);

  useEffect(() => {
    if (!isMobile || !isComposerRoute) {
      setNavExpanded(false);
    }
  }, [isMobile, isComposerRoute]);

  useEffect(() => {
    if (
      typeof document === "undefined" ||
      typeof MutationObserver === "undefined"
    ) {
      return;
    }
    const root = document.documentElement;
    const closeIfKeyboardOpen = () => {
      if (root.hasAttribute("data-keyboard-open")) {
        setNavExpanded(false);
      }
    };
    closeIfKeyboardOpen();
    const observer = new MutationObserver(closeIfKeyboardOpen);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["data-keyboard-open"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!navExpanded || typeof document === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setNavExpanded(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [navExpanded]);

  const dockValue = useMemo<MobileChatDockValue>(
    () => ({ isComposerRoute, navExpanded, setNavExpanded }),
    [isComposerRoute, navExpanded],
  );

  return (
    <TabBarVisible.Provider value={visible}>
      <MobileChatDockContext.Provider value={dockValue}>
        {children}
      </MobileChatDockContext.Provider>
    </TabBarVisible.Provider>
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

/**
 * State for the mobile composer-route morphing dock. Returns `null` outside
 * {@link MobileTabBarShell}.
 */
export function useMobileChatDock(): MobileChatDockValue | null {
  return useContext(MobileChatDockContext);
}

const OVERLAY_SCROLLER_SELECTOR =
  '[role="dialog"], [data-slot="popover-content"], [data-slot="combobox-content"], [data-slot="sheet-content"]';

function readClampedScrollTop(target: EventTarget | null): number | null {
  if (!target || typeof window === "undefined") return null;
  const minHeight = window.innerHeight / 2;

  if (
    target === document ||
    target === document.documentElement ||
    target === document.body
  ) {
    const el = document.scrollingElement ?? document.documentElement;
    if (el.scrollHeight <= el.clientHeight || el.clientHeight < minHeight) {
      return null;
    }
    return Math.max(
      0,
      Math.min(el.scrollTop, el.scrollHeight - el.clientHeight),
    );
  }

  if (target instanceof HTMLElement) {
    if (target.closest(OVERLAY_SCROLLER_SELECTOR)) return null;
    if (
      target.scrollHeight <= target.clientHeight ||
      target.clientHeight < minHeight
    ) {
      return null;
    }
    return Math.max(
      0,
      Math.min(target.scrollTop, target.scrollHeight - target.clientHeight),
    );
  }

  return null;
}

function focusActiveOrFirstNavItem(container: HTMLElement | null) {
  if (!container) return;
  const target =
    container.querySelector<HTMLElement>('[aria-current="page"]') ??
    container.querySelector<HTMLElement>("a, button");
  target?.focus();
}

export function MobileTabBar() {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const navigation = useNavigationItems();
  const visible = useMobileTabBarVisible();
  const dock = useMobileChatDock();
  const reduceMotion = useReducedMotion();
  const [collapsed, setCollapsed] = useState(false);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const focusPillOnExpandRef = useRef(false);
  const scrollStateRef = useRef<{
    target: EventTarget | null;
    lastTop: number;
    anchorTop: number;
    direction: "up" | "down" | null;
  }>({ target: null, lastTop: 0, anchorTop: 0, direction: null });

  const prevPathnameRef = useRef(pathname);
  useEffect(() => {
    if (prevPathnameRef.current !== pathname) {
      prevPathnameRef.current = pathname;
      setCollapsed(false);
      scrollStateRef.current = {
        target: null,
        lastTop: 0,
        anchorTop: 0,
        direction: null,
      };
    }
  }, [pathname]);

  useEffect(() => {
    if (!visible || typeof document === "undefined") {
      setCollapsed(false);
      scrollStateRef.current = {
        target: null,
        lastTop: 0,
        anchorTop: 0,
        direction: null,
      };
      return;
    }

    const onScroll = (event: Event) => {
      if (openMobile) return;
      const top = readClampedScrollTop(event.target);
      if (top === null) return;
      const state = scrollStateRef.current;

      if (top < SCROLL_TOP_RESET_PX) {
        state.target = event.target;
        state.lastTop = top;
        state.anchorTop = top;
        state.direction = null;
        setCollapsed(false);
        return;
      }

      if (state.target !== null && state.target !== event.target) {
        state.target = event.target;
        state.lastTop = top;
        state.anchorTop = top;
        state.direction = null;
        return;
      }

      state.target = event.target;
      const step = top - state.lastTop;
      if (step > 0) {
        if (state.direction !== "down") {
          state.direction = "down";
          state.anchorTop = state.lastTop;
        }
        if (top - state.anchorTop > SCROLL_COLLAPSE_PX) {
          setCollapsed(true);
        }
      } else if (step < 0) {
        if (state.direction !== "up") {
          state.direction = "up";
          state.anchorTop = state.lastTop;
        }
        if (state.anchorTop - top > SCROLL_EXPAND_PX) {
          setCollapsed(false);
        }
      }
      state.lastTop = top;
    };

    document.addEventListener("scroll", onScroll, {
      passive: true,
      capture: true,
    });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [visible, openMobile]);

  const isComposerRoute = dock?.isComposerRoute ?? false;
  const navExpanded = dock?.navExpanded ?? false;

  useEffect(() => {
    if (isMobile && isComposerRoute && navExpanded) {
      focusActiveOrFirstNavItem(pillRef.current);
    }
  }, [isMobile, isComposerRoute, navExpanded]);

  useEffect(() => {
    if (!collapsed && focusPillOnExpandRef.current) {
      focusPillOnExpandRef.current = false;
      focusActiveOrFirstNavItem(pillRef.current);
    }
  }, [collapsed]);

  if (!visible && !(isMobile && isComposerRoute)) return null;

  // What the menu opens: the conversations and the menu in the app, settings sections in Settings.
  const section = pathname.startsWith("/settings")
    ? { short: "Settings", label: "Settings sections" }
    : { short: "Menu", label: "Conversations and menu" };

  const tabs: Tab[] = [
    {
      key: "home",
      label: "Chat",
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
   * One item is always the place you are in. On composer routes the Chat tab represents the active
   * conversation; otherwise a page none of the tabs covers lives behind the menu.
   */
  const current = isComposerRoute
    ? tabs.find((tab) => tab.key === "home")
    : tabs.find((tab) =>
        tab.exact
          ? pathname === tab.to
          : pathname === tab.to || pathname.startsWith(`${tab.to}/`),
      );
  const pillTransition = reduceMotion ? INSTANT : PILL_SPRING;

  const renderPillContents = (composerMorph: boolean) => (
    <>
      {/*
       * The menu leads, on the side its sheet slides in from, so the thumb and the sheet move the
       * same way. It says where you are when the place is behind it ("Settings", "Menu").
       */}
      <button
        aria-current={current ? undefined : "page"}
        aria-expanded={openMobile}
        // The name starts with the word on screen, when there is one.
        aria-label={
          current ? section.label : `${section.short}: ${section.label}`
        }
        className={ITEM}
        data-active={current ? undefined : ""}
        data-slot="mobile-tab-bar-menu"
        onClick={() => {
          setOpenMobile(true);
          if (composerMorph) {
            dock?.setNavExpanded(false);
          }
        }}
        type="button"
      >
        <TabFace
          active={!current}
          icon={<IconMenu2 className="size-5 shrink-0" stroke={1.75} />}
          label={section.short}
          reduceMotion={reduceMotion}
          transition={pillTransition}
        />
      </button>
      <span
        aria-hidden="true"
        className="mx-0.5 h-5 w-px shrink-0 bg-foreground/[0.08] dark:bg-white/[0.10]"
      />
      {tabs.map((tab) => {
        const active = tab === current;
        const handleClick = composerMorph
          ? (event: MouseEvent<HTMLAnchorElement>) => {
              if (tab.key === "home") {
                event.preventDefault();
              }
              dock?.setNavExpanded(false);
            }
          : undefined;
        return (
          <Link
            aria-current={active ? "page" : undefined}
            aria-label={tab.label}
            className={ITEM}
            data-active={active ? "" : undefined}
            key={tab.key}
            onClick={handleClick}
            to={tab.to}
          >
            <TabFace
              active={active}
              icon={<tab.icon className="size-5 shrink-0" stroke={1.75} />}
              label={tab.label}
              reduceMotion={reduceMotion}
              transition={pillTransition}
            />
          </Link>
        );
      })}
    </>
  );

  // Composer routes: morph the centered nav pill in place when expanded from the composer.
  if (isMobile && isComposerRoute) {
    return (
      <>
        {navExpanded ? (
          <button
            aria-label="Close navigation"
            className="fixed inset-0 z-20 cursor-default bg-transparent"
            data-slot="mobile-tab-bar-backdrop"
            onClick={() => dock?.setNavExpanded(false)}
            tabIndex={-1}
            type="button"
          />
        ) : null}
        <AnimatePresence>
          {navExpanded ? (
            <motion.nav
              animate={{ opacity: 1, scale: 1, y: 0, filter: "blur(0px)" }}
              aria-label="Main"
              className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center bg-gradient-to-t from-background/60 via-background/20 to-transparent px-4 pt-5 pb-[var(--safe-bottom-tab-bar)] [[data-keyboard-open]_&]:hidden"
              data-slot="mobile-tab-bar"
              exit={
                reduceMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.92, y: 8, filter: "blur(4px)" }
              }
              initial={
                reduceMotion
                  ? false
                  : { opacity: 0, scale: 0.92, y: 8, filter: "blur(4px)" }
              }
              key="composer-morph-nav"
              transition={reduceMotion ? INSTANT : MORPH_SPRING}
            >
              <div
                className="chat-glass pointer-events-auto flex max-w-full items-center gap-0.5 rounded-full p-1"
                ref={pillRef}
              >
                {renderPillContents(true)}
              </div>
            </motion.nav>
          ) : null}
        </AnimatePresence>
      </>
    );
  }

  const ActiveOrbIcon = current ? current.icon : IconMenu2;

  return (
    /*
     * The nav is the scrim: a fade from the page's own background up to nothing, so a card scrolling
     * under the capsule dissolves into it instead of colliding with its edge. It never takes a tap;
     * only the capsule (or collapsed orb) does. While the software keyboard is up
     * (`html[data-keyboard-open]`, see lib/visual-viewport.ts) it stands down, so it never rides on
     * top of the keyboard.
     */
    <nav
      aria-label="Main"
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-0 z-30 flex px-4 pt-5 pb-[var(--safe-bottom-tab-bar)] [[data-keyboard-open]_&]:hidden",
        collapsed
          ? "justify-start"
          : "justify-center bg-gradient-to-t from-background/60 via-background/20 to-transparent",
      )}
      data-collapsed={collapsed ? "" : undefined}
      data-slot="mobile-tab-bar"
    >
      {collapsed ? (
        <motion.button
          animate={{ opacity: 1, scale: 1 }}
          aria-expanded={false}
          aria-label="Expand navigation"
          className="chat-glass pointer-events-auto inline-flex size-12 shrink-0 touch-manipulation select-none items-center justify-center rounded-full text-foreground outline-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] transition-[scale] duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.94] active:duration-instant motion-reduce:scale-100!"
          data-slot="mobile-tab-bar-orb"
          initial={reduceMotion ? false : { opacity: 0, scale: 0.85 }}
          key="orb"
          onClick={() => {
            scrollStateRef.current.direction = null;
            scrollStateRef.current.anchorTop = scrollStateRef.current.lastTop;
            focusPillOnExpandRef.current = true;
            setCollapsed(false);
          }}
          transition={pillTransition}
          type="button"
        >
          <ActiveOrbIcon className="size-5 shrink-0" stroke={1.75} />
        </motion.button>
      ) : (
        <motion.div
          animate={{ opacity: 1, scale: 1 }}
          className="chat-glass pointer-events-auto flex max-w-full items-center gap-0.5 rounded-full p-1"
          initial={reduceMotion ? false : { opacity: 0, scale: 0.92 }}
          key="pill"
          ref={pillRef}
          transition={pillTransition}
        >
          {renderPillContents(false)}
        </motion.div>
      )}
    </nav>
  );
}

/**
 * An item's inside: the capsule when it is the current place, the icon, and its name sliding open
 * beside it. One `layoutId` across every item, so moving between places glides the one capsule from
 * the old item to the new rather than fading one out and another in.
 */
function TabFace({
  active,
  icon,
  label,
  reduceMotion,
  transition,
}: {
  active: boolean;
  icon: ReactNode;
  label: string;
  reduceMotion: boolean | null;
  transition: typeof PILL_SPRING | typeof INSTANT;
}) {
  return (
    <>
      {active ? (
        <motion.span
          aria-hidden="true"
          className="-z-10 absolute inset-0 rounded-full bg-surface-selected"
          layoutId="mobile-tab-bar-pill"
          transition={transition}
        />
      ) : null}
      {icon}
      {/* The place you are in says its name; the others stay icons, so all of them fit a phone. */}
      <AnimatePresence initial={false}>
        {active ? (
          <motion.span
            animate={{ opacity: 1, width: "auto" }}
            className="overflow-hidden whitespace-nowrap font-medium text-sm"
            exit={{ opacity: 0, width: 0 }}
            initial={reduceMotion ? false : { opacity: 0, width: 0 }}
            key="label"
            transition={transition}
          >
            {/* The gap lives inside, so a closed label leaves no space after the icon. */}
            <span className="block pr-1 pl-1.5">{label}</span>
          </motion.span>
        ) : null}
      </AnimatePresence>
    </>
  );
}
