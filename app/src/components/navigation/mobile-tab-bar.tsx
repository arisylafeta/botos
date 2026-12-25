import {
  IconHome,
  IconMenu2,
  IconMessageCirclePlus,
  IconStack2,
} from "@tabler/icons-react";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import {
  AnimatePresence,
  LayoutGroup,
  motion,
  useReducedMotion,
} from "motion/react";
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
import "@/components/channels/chat-liquid.css";
import { cn } from "@/lib/utils";

/**
 * Where a thumb goes on a phone: one capsule floating over the foot of the page, holding the
 * four primary controls a person reaches for (Sidebar, Chat, Home, Artifact Pane).
 *
 * On composer routes (including `/board` and conversations), the composer owns the foot of the
 * screen and morphs in-place with this pill via shared `layoutId="mobile-dock-shell"`.
 */

/** Routes whose foot belongs to a composer (Mobile Home and Mobile Chat share morph dock behavior). */
const COMPOSER_ROUTES = /^\/(board|channel|group|start|s|bot)(\/|$)/;

/** Routes that belong to the Chat surface. */
const CHAT_ROUTES = /^\/(channel|group|start|s|bot)(\/|$)/;

/** Routes that support toggling `?pane=artifacts` in place. */
const ARTIFACT_PANE_ROUTES =
  /^\/(board|bot)(\/|$)|^\/channel\/(?!new(\/|$))[^/]+(\/|$)/;

type Tab = {
  key: "chat" | "home";
  label: string;
  to: "/" | "/board";
  icon: ComponentType<{ className?: string; stroke?: number }>;
};

const TABS: readonly Tab[] = [
  {
    key: "chat",
    label: "Chat",
    to: "/",
    icon: IconMessageCirclePlus,
  },
  {
    key: "home",
    label: "Home",
    to: "/board",
    icon: IconHome,
  },
];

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

/** The shared-`layoutId` composer <-> nav morph spring. */
export const DOCK_MORPH_SPRING = {
  type: "spring",
  stiffness: 440,
  damping: 34,
  mass: 0.78,
} as const;

export const MOBILE_DOCK_LAYOUT_ID = "mobile-dock-shell";

const INSTANT = { duration: 0 } as const;
const SCRIM_TRANSITION = { duration: 0.22, ease: [0.22, 1, 0.36, 1] } as const;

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
 * morphing dock state on mobile composer routes inside a shared `LayoutGroup`.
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
        <LayoutGroup id="mobile-dock">{children}</LayoutGroup>
      </MobileChatDockContext.Provider>
    </TabBarVisible.Provider>
  );
}

/**
 * Whether the tab bar is on screen right now. The sidebar toggle asks: the bar's menu item opens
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

export function readClampedScrollTop(
  target: EventTarget | null,
): number | null {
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

function isHomePathname(pathname: string): boolean {
  return pathname === "/board" || pathname.startsWith("/board/");
}

function isChatPathname(pathname: string): boolean {
  return pathname === "/" || CHAT_ROUTES.test(pathname);
}

export function MobileTabBar() {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const search = useLocation({
    select: (location) => location.search as Record<string, unknown>,
  });
  const navigate = useNavigate();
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

  const current: Tab | undefined = isHomePathname(pathname)
    ? TABS[1]
    : isChatPathname(pathname)
      ? TABS[0]
      : undefined;

  const artifactsPaneOpen =
    search?.pane === "artifacts" ||
    Boolean(search?.artifact) ||
    Boolean(search?.watch);
  const pillTransition = reduceMotion ? INSTANT : PILL_SPRING;
  const morphTransition = reduceMotion ? INSTANT : DOCK_MORPH_SPRING;

  const handleArtifactPaneClick = (composerMorph: boolean) => {
    if (ARTIFACT_PANE_ROUTES.test(pathname)) {
      void navigate({
        to: ".",
        search: ((prev: Record<string, unknown>) => {
          const isOpen =
            prev.pane === "artifacts" ||
            Boolean(prev.artifact) ||
            Boolean(prev.watch);
          return isOpen
            ? {
                ...prev,
                pane: undefined,
                artifact: undefined,
                watch: undefined,
              }
            : { ...prev, pane: "artifacts" };
        }) as never,
      });
    } else {
      void navigate({
        to: "/board",
        search: { pane: "artifacts" },
      });
    }
    if (composerMorph) {
      dock?.setNavExpanded(false);
    }
  };

  const renderStaggeredItem = (
    key: string,
    index: number,
    composerMorph: boolean,
    node: ReactNode,
  ) => {
    if (!composerMorph) return node;
    return (
      <motion.div
        animate={{ opacity: 1, scale: 1 }}
        className="inline-flex shrink-0 items-center"
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
        initial={reduceMotion ? false : { opacity: 0, scale: 0.92 }}
        key={key}
        transition={
          reduceMotion
            ? INSTANT
            : {
                duration: 0.16,
                delay: index * 0.025,
                ease: [0.22, 1, 0.36, 1],
              }
        }
      >
        {node}
      </motion.div>
    );
  };

  const renderPillContents = (composerMorph: boolean) => (
    <>
      {/* 1. Sidebar */}
      {renderStaggeredItem(
        "sidebar",
        0,
        composerMorph,
        <button
          aria-current={current ? undefined : "page"}
          aria-expanded={openMobile}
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
        </button>,
      )}
      <span
        aria-hidden="true"
        className="mx-0.5 h-5 w-px shrink-0 bg-foreground/[0.08] dark:bg-white/[0.10]"
      />
      {/* 2. Chat & 3. Home */}
      {TABS.map((tab, tabIndex) => {
        const active = tab === current;
        const handleClick = composerMorph
          ? (event: MouseEvent<HTMLAnchorElement>) => {
              if (active && navExpanded) {
                event.preventDefault();
              }
              dock?.setNavExpanded(false);
            }
          : undefined;
        return renderStaggeredItem(
          tab.key,
          tabIndex + 1,
          composerMorph,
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
          </Link>,
        );
      })}
      {/* 4. Artifact Pane */}
      {renderStaggeredItem(
        "artifacts",
        3,
        composerMorph,
        <button
          aria-label="Artifact pane"
          aria-pressed={artifactsPaneOpen}
          className={cn(
            ITEM,
            artifactsPaneOpen && "bg-surface-selected/75 text-foreground",
          )}
          data-active={artifactsPaneOpen ? "" : undefined}
          data-slot="mobile-tab-bar-artifacts"
          onClick={() => handleArtifactPaneClick(composerMorph)}
          type="button"
        >
          <IconStack2 className="size-5 shrink-0" stroke={1.75} />
        </button>,
      )}
    </>
  );

  // Composer routes (Home `/board` and Chat): morph the centered nav pill in place via shared layoutId.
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
              animate={{ opacity: 1 }}
              aria-label="Main"
              className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center bg-gradient-to-t from-background/60 via-background/20 to-transparent px-4 pt-5 pb-[var(--safe-bottom-tab-bar)] [[data-keyboard-open]_&]:hidden"
              data-slot="mobile-tab-bar"
              exit={{ opacity: 0 }}
              initial={reduceMotion ? false : { opacity: 0 }}
              key="composer-morph-nav"
              transition={reduceMotion ? INSTANT : SCRIM_TRANSITION}
            >
              <motion.div
                className="chat-glass pointer-events-auto flex max-w-full items-center gap-0.5 p-1"
                layoutId={MOBILE_DOCK_LAYOUT_ID}
                ref={pillRef}
                style={{ borderRadius: 28 }}
                transition={morphTransition}
              >
                {renderPillContents(true)}
              </motion.div>
            </motion.nav>
          ) : null}
        </AnimatePresence>
      </>
    );
  }

  const ActiveOrbIcon = current ? current.icon : IconMenu2;

  return (
    /*
     * Persistent bottom capsule that smoothly morphs between the centered 4-item pill and the
     * bottom-left orb on scroll, with continuous scrim opacity interpolation rather than abrupt
     * unmount/remount swapping.
     */
    <nav
      aria-label="Main"
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-0 z-30 flex px-4 pt-5 pb-[var(--safe-bottom-tab-bar)] [[data-keyboard-open]_&]:hidden",
        collapsed ? "justify-start" : "justify-center",
      )}
      data-collapsed={collapsed ? "" : undefined}
      data-slot="mobile-tab-bar"
    >
      <motion.div
        animate={{ opacity: collapsed ? 0 : 1 }}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-t from-background/60 via-background/20 to-transparent"
        initial={false}
        transition={reduceMotion ? INSTANT : SCRIM_TRANSITION}
      />
      <motion.div
        className="chat-glass pointer-events-auto flex max-w-full items-center p-1"
        layout={!reduceMotion}
        style={{ borderRadius: 9999 }}
        transition={pillTransition}
      >
        <AnimatePresence initial={false} mode="popLayout">
          {collapsed ? (
            <motion.button
              animate={{ opacity: 1, scale: 1 }}
              aria-expanded={false}
              aria-label="Expand navigation"
              className="inline-flex size-11 shrink-0 touch-manipulation select-none items-center justify-center rounded-full text-foreground outline-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] transition-[scale] duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.94] active:duration-instant motion-reduce:scale-100!"
              data-slot="mobile-tab-bar-orb"
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
              initial={reduceMotion ? false : { opacity: 0, scale: 0.85 }}
              key="orb"
              onClick={() => {
                scrollStateRef.current.direction = null;
                scrollStateRef.current.anchorTop =
                  scrollStateRef.current.lastTop;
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
              className="flex max-w-full items-center gap-0.5"
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
              initial={reduceMotion ? false : { opacity: 0, scale: 0.94 }}
              key="pill-items"
              ref={pillRef}
              transition={pillTransition}
            >
              {renderPillContents(false)}
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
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
