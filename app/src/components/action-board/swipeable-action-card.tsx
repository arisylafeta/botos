import { IconCheck, IconX } from "@tabler/icons-react";
import {
  animate,
  motion,
  type PanInfo,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "motion/react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const SWIPE_OFFSET_THRESHOLD = 96;
const SWIPE_VELOCITY_THRESHOLD = 500;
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

  const x = useMotionValue(0);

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

  const handleDragEnd = (
    _event: MouseEvent | TouchEvent | PointerEvent,
    info: PanInfo,
  ) => {
    if (!dragEnabled) return;

    const shouldReject =
      info.offset.x <= -SWIPE_OFFSET_THRESHOLD ||
      info.velocity.x <= -SWIPE_VELOCITY_THRESHOLD;
    const shouldApprove =
      canApprove &&
      (info.offset.x >= SWIPE_OFFSET_THRESHOLD ||
        info.velocity.x >= SWIPE_VELOCITY_THRESHOLD);

    if (shouldReject) {
      onReject?.();
    } else if (shouldApprove) {
      onApprove?.();
    }

    animate(x, 0, SNAP_BACK_SPRING);
  };

  return (
    <div
      className={cn("relative overflow-hidden rounded-[16px]", className)}
      data-slot="swipeable-action-card"
    >
      {/* Underlay swipe badges */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 flex items-center justify-between px-4"
      >
        {canApprove ? (
          <motion.div
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-emerald-600 dark:text-emerald-400"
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

      {/* Draggable foreground card with progressive tint overlays */}
      <motion.div
        className="relative touch-pan-y select-none"
        drag={dragEnabled ? "x" : false}
        dragConstraints={{ left: 0, right: 0 }}
        dragDirectionLock
        dragElastic={{ left: 0.45, right: canApprove ? 0.45 : 0.08 }}
        dragTransition={{ bounceStiffness: 520, bounceDamping: 36 }}
        onDragEnd={handleDragEnd}
        style={{ x }}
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
