import { IconCheck, IconX } from "@tabler/icons-react";
import {
  animate,
  motion,
  type PanInfo,
  useDragControls,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "motion/react";
import {
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";

const SWIPE_OFFSET_THRESHOLD = 96;
const SWIPE_VELOCITY_THRESHOLD = 500;
const SWIPE_VELOCITY_MIN_OFFSET = 48;
const INTERACTIVE_DRAG_IGNORE_SELECTOR =
  "input, textarea, button, a, select, pre, code, table, video, audio";
const SNAP_BACK_SPRING = {
  type: "spring" as const,
  stiffness: 520,
  damping: 36,
};

export interface SwipeableActionCardProps {
  children: ReactNode;
  canApprove?: boolean;
  disabled?: boolean;
  approveLabel?: string;
  rejectLabel?: string;
  onApprove?: () => void;
  onReject?: () => void;
  className?: string;
}

export function SwipeableActionCard({
  children,
  canApprove = false,
  disabled = false,
  approveLabel = "Approve",
  rejectLabel,
  onApprove,
  onReject,
  className,
}: SwipeableActionCardProps) {
  const prefersReducedMotion = useReducedMotion();
  const dragEnabled = !disabled && !prefersReducedMotion;
  const resolvedRejectLabel =
    rejectLabel ?? (canApprove ? "Reject" : "Dismiss");

  const dragControls = useDragControls();
  const suppressClickUntilRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isCoarsePointer, setIsCoarsePointer] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(pointer: coarse)").matches
      : false,
  );
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const mq = window.matchMedia("(pointer: coarse)");
    const update = () => setIsCoarsePointer(mq.matches);
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotate = useTransform(x, [-180, 0, 180], [-5, 0, 5]);

  const rejectTintOpacity = useTransform(
    x,
    [-SWIPE_OFFSET_THRESHOLD, 0],
    [0.2, 0],
  );
  const approveTintOpacity = useTransform(
    x,
    [0, SWIPE_OFFSET_THRESHOLD],
    [0, 0.2],
  );

  const rejectBadgeOpacity = useTransform(
    x,
    [-SWIPE_OFFSET_THRESHOLD, -24, 0],
    [1, 0.55, 0],
  );
  const rejectBadgeScale = useTransform(
    x,
    [-SWIPE_OFFSET_THRESHOLD, -24, 0],
    [1, 0.92, 0.85],
  );

  const approveBadgeOpacity = useTransform(
    x,
    [0, 24, SWIPE_OFFSET_THRESHOLD],
    [0, 0.55, 1],
  );
  const approveBadgeScale = useTransform(
    x,
    [0, 24, SWIPE_OFFSET_THRESHOLD],
    [0.85, 0.92, 1],
  );

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragEnabled || (event.pointerType === "mouse" && event.button !== 0)) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Node) || !event.currentTarget.contains(target)) {
      return;
    }
    if (
      target instanceof Element &&
      target.closest(INTERACTIVE_DRAG_IGNORE_SELECTOR)
    ) {
      return;
    }
    dragControls.start(event);
  };

  const handleDragStart = () => {
    setIsDragging(true);
    if (typeof window !== "undefined") {
      window.getSelection?.()?.removeAllRanges();
    }
  };

  const handleClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (Date.now() < suppressClickUntilRef.current) {
      suppressClickUntilRef.current = 0;
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const handleDragEnd = (
    _event: globalThis.MouseEvent | TouchEvent | globalThis.PointerEvent,
    info: PanInfo,
  ) => {
    setIsDragging(false);
    if (Math.abs(info.offset.x) > 4 || Math.abs(info.offset.y) > 4) {
      suppressClickUntilRef.current = Date.now() + 300;
    }

    if (!dragEnabled) return;

    const isHorizontal = Math.abs(info.offset.x) > Math.abs(info.offset.y);
    const shouldReject =
      isHorizontal &&
      (info.offset.x <= -SWIPE_OFFSET_THRESHOLD ||
        (info.offset.x <= -SWIPE_VELOCITY_MIN_OFFSET &&
          info.velocity.x <= -SWIPE_VELOCITY_THRESHOLD));
    const shouldApprove =
      canApprove &&
      isHorizontal &&
      (info.offset.x >= SWIPE_OFFSET_THRESHOLD ||
        (info.offset.x >= SWIPE_VELOCITY_MIN_OFFSET &&
          info.velocity.x >= SWIPE_VELOCITY_THRESHOLD));

    if (shouldReject) {
      onReject?.();
    } else if (shouldApprove) {
      onApprove?.();
    }

    animate(x, 0, SNAP_BACK_SPRING);
    animate(y, 0, SNAP_BACK_SPRING);
  };

  return (
    <div
      className={cn("relative rounded-[16px]", isDragging && "z-30", className)}
      data-slot="swipeable-action-card"
    >
      {/* Underlay swipe badges */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex items-center justify-between px-4"
      >
        {canApprove ? (
          <motion.div
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-700 dark:text-emerald-400"
            style={{ opacity: approveBadgeOpacity, scale: approveBadgeScale }}
          >
            <IconCheck className="size-4 shrink-0" stroke={2.2} />
            <span>{approveLabel}</span>
          </motion.div>
        ) : (
          <span />
        )}

        <motion.div
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-destructive"
          style={{ opacity: rejectBadgeOpacity, scale: rejectBadgeScale }}
        >
          <span>{resolvedRejectLabel}</span>
          <IconX className="size-4 shrink-0" stroke={2.2} />
        </motion.div>
      </div>

      {/* Free-floating Kanban-style draggable foreground card */}
      <motion.div
        className={cn(
          "relative origin-center touch-pan-y",
          dragEnabled && "cursor-grab active:cursor-grabbing",
        )}
        drag={dragEnabled ? (isCoarsePointer ? "x" : true) : false}
        dragConstraints={{ left: 0, right: 0, top: 0, bottom: 0 }}
        dragControls={dragControls}
        dragDirectionLock={isCoarsePointer}
        dragElastic={{
          left: 0.65,
          right: canApprove ? 0.65 : 0.2,
          top: 0.35,
          bottom: 0.35,
        }}
        dragListener={false}
        dragTransition={{ bounceStiffness: 460, bounceDamping: 32 }}
        onClickCapture={handleClickCapture}
        onDragEnd={handleDragEnd}
        onDragStart={handleDragStart}
        onPointerDown={handlePointerDown}
        style={{ x, y, rotate }}
        whileDrag={{ scale: 1.02, zIndex: 30 }}
      >
        {children}

        {/* Progressive red tint overlay on left drag */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[16px] bg-destructive"
          style={{ opacity: rejectTintOpacity }}
        />

        {/* Progressive green tint overlay on right drag (approval cards only) */}
        {canApprove ? (
          <motion.div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-[16px] bg-emerald-500"
            style={{ opacity: approveTintOpacity }}
          />
        ) : null}
      </motion.div>
    </div>
  );
}
