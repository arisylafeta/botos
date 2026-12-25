import { IconHome } from "@tabler/icons-react";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import {
  type MotionStyle,
  motion,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "motion/react";
import type { RefObject } from "react";
import { cn } from "@/lib/utils";

const SCROLL_START_PX = 16;
const SCROLL_END_PX = 96;

const SCROLL_HOME_SPRING = {
  stiffness: 320,
  damping: 32,
  mass: 0.6,
} as const;

/**
 * Continuous Scroll-to-Home Liquid Glass pill for desktop non-Home pages.
 *
 * Safely no-ops when rendered outside a TanStack Router provider (such as in
 * the browser extension or isolated component tests) or on the Home route
 * (`/board`) itself.
 */
export function ScrollHomePill({
  scrollerRef,
  className,
}: {
  scrollerRef: RefObject<HTMLElement | null>;
  className?: string;
}) {
  const router = useRouter({ warn: false });
  if (!router) return null;
  return (
    <ScrollHomePillInner className={className} scrollerRef={scrollerRef} />
  );
}

function ScrollHomePillInner({
  scrollerRef,
  className,
}: {
  scrollerRef: RefObject<HTMLElement | null>;
  className?: string;
}) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const reduceMotion = useReducedMotion();
  const { scrollY } = useScroll({ container: scrollerRef });

  const rawProgress = useTransform(
    scrollY,
    [SCROLL_START_PX, SCROLL_END_PX],
    [0, 1],
    { clamp: true },
  );
  const springProgress = useSpring(rawProgress, SCROLL_HOME_SPRING);
  const progress = reduceMotion ? rawProgress : springProgress;

  const labelMaxWidth = useTransform(progress, [0, 1], [52, 0]);
  const labelOpacity = useTransform(progress, [0, 0.55], [1, 0]);
  const labelPaddingRight = useTransform(progress, [0, 1], [12, 0]);

  if (pathname === "/board" || pathname.startsWith("/board/")) {
    return null;
  }

  return (
    <div
      className={cn(
        "pointer-events-none sticky top-3 z-20 hidden h-0 justify-end overflow-visible px-4 md:flex",
        className,
      )}
      data-slot="scroll-home-pill-anchor"
    >
      <motion.div
        className="liquid-scroll-pill liquid-press pointer-events-auto inline-flex h-9 min-w-9 shrink-0 items-center rounded-full"
        data-slot="scroll-home-pill"
        style={{ "--scroll-p": progress } as MotionStyle}
      >
        <Link
          aria-label="Home"
          className="inline-flex h-9 min-w-9 items-center justify-center rounded-full text-foreground/85 outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
          to="/board"
        >
          <span className="inline-flex size-9 shrink-0 items-center justify-center">
            <IconHome className="size-4 shrink-0" stroke={1.85} />
          </span>
          <motion.span
            className="overflow-hidden whitespace-nowrap font-medium text-[13px] leading-none"
            style={{
              maxWidth: labelMaxWidth,
              opacity: labelOpacity,
              paddingRight: labelPaddingRight,
            }}
          >
            Home
          </motion.span>
        </Link>
      </motion.div>
    </div>
  );
}
