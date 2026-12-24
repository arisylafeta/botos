import { IconArrowRight, IconCheck } from "@tabler/icons-react";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Tactile Slide-to-Confirm pill supporting pointer drag (mouse & touch),
 * click-to-confirm, and keyboard Enter / Space activation.
 */
export function SlideToConfirm({
  label,
  onConfirm,
  disabled = false,
  className,
}: {
  label: string;
  onConfirm: () => void;
  disabled?: boolean;
  className?: string;
}) {
  const trackRef = useRef<HTMLButtonElement | null>(null);
  const dragState = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    maxX: number;
    moved: boolean;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    maxX: 1,
    moved: false,
  });

  const [offsetX, setOffsetX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const progress =
    dragState.current.maxX > 0
      ? Math.min(1, Math.max(0, offsetX / dragState.current.maxX))
      : 0;

  const triggerConfirm = (maxX: number) => {
    if (disabled || confirmed) return;
    setConfirmed(true);
    setDragging(false);
    setOffsetX(maxX);
    onConfirm();
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || confirmed) return;
    const track = trackRef.current;
    if (!track) return;
    const maxX = Math.max(1, track.clientWidth - 40);
    dragState.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      maxX,
      moved: false,
    };
    setDragging(true);
    try {
      track.setPointerCapture(event.pointerId);
    } catch {
      // Ignore in test environments without pointer capture.
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const st = dragState.current;
    if (!st.active || st.pointerId !== event.pointerId) return;
    const delta = event.clientX - st.startX;
    if (Math.abs(delta) > 5) st.moved = true;
    setOffsetX(Math.max(0, Math.min(st.maxX, delta)));
  };

  const finishDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    const st = dragState.current;
    if (!st.active || st.pointerId !== event.pointerId) return;
    st.active = false;
    setDragging(false);
    try {
      trackRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore if capture was already released.
    }

    const delta = event.clientX - st.startX;
    const ratio = delta / st.maxX;
    if (!st.moved || ratio >= 0.68) {
      triggerConfirm(st.maxX);
    } else {
      setOffsetX(0);
    }
  };

  const handleClick = () => {
    if (disabled || confirmed || dragState.current.moved) return;
    const maxX = Math.max(1, (trackRef.current?.clientWidth ?? 220) - 40);
    triggerConfirm(maxX);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || confirmed) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const maxX = Math.max(1, (trackRef.current?.clientWidth ?? 220) - 40);
      triggerConfirm(maxX);
    }
  };

  return (
    <button
      aria-label={label}
      className={cn(
        "relative flex h-10 min-w-[185px] flex-1 cursor-pointer select-none items-center justify-center overflow-hidden rounded-full border-0 bg-primary text-primary-foreground touch-none shadow-[inset_0_1px_0_rgb(255_255_255/0.18),0_2px_10px_rgb(0_0_0/0.2)] transition-opacity duration-fast hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-55",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
      disabled={disabled}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onPointerCancel={finishDrag}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      ref={trackRef}
      type="button"
    >
      <span
        className="pointer-events-none pl-7 text-[12.5px] font-semibold tracking-[-0.01em] transition-opacity duration-fast"
        style={{ opacity: confirmed ? 0 : Math.max(0.18, 1 - progress * 1.35) }}
      >
        {label}
      </span>

      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-1 left-1 grid size-8 place-items-center rounded-full bg-primary-foreground text-primary shadow-[0_2px_6px_rgb(0_0_0/0.25)]",
          !dragging && "transition-transform duration-200 ease-out",
        )}
        style={{ transform: `translateX(${offsetX}px)` }}
      >
        {confirmed ? (
          <IconCheck className="size-4" stroke={2.4} />
        ) : (
          <IconArrowRight className="size-4" stroke={2.2} />
        )}
      </span>
    </button>
  );
}
