import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import { memo, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import type { Turn } from "./transcript-turns";

type RailProps = {
  turns: readonly Turn[];
  /** The id of the turn being read. */
  active: string | null;
  onJump: (turn: Turn) => void;
};

function sameTurn(a: Turn, b: Turn): boolean {
  return (
    a.id === b.id &&
    a.index === b.index &&
    a.prompt === b.prompt &&
    a.reply === b.reply
  );
}

/**
 * The transcript re-renders on every streamed chunk and rebuilds its turns each time; the rail
 * redraws only when what it shows has changed, and then only the marks that did.
 */
export function sameRail(a: RailProps, b: RailProps): boolean {
  return (
    a.active === b.active &&
    a.onJump === b.onJump &&
    a.turns.length === b.turns.length &&
    a.turns.every((turn, index) => {
      const other = b.turns[index];
      return other !== undefined && sameTurn(turn, other);
    })
  );
}

/**
 * A rail in the margin beside a conversation: a mark per turn, the one being read drawn longer.
 * Hovering or focusing a mark previews its turn — what the person sent, and the start of the
 * reply — and choosing it goes there.
 *
 * Only where the margin is wide enough to hold it clear of the messages (`@4xl` of the scroller,
 * 896px: the transcript's 768px `max-w-3xl` column, and 64px either side for the marks and a gap
 * after them), and only once there are three turns or more: with two, both are a scroll apart and
 * two loose dashes in the gutter read as a stray glyph, not a control (QA B-notes-1725 #2). The
 * marks sit on a quiet inset capsule so the rail reads as one control.
 */
export const TranscriptRail = memo(function TranscriptRail({
  turns,
  active,
  onJump,
}: RailProps) {
  const listRef = useRef<HTMLOListElement | null>(null);

  /* A long conversation's rail scrolls; keep the current mark on it. */
  useEffect(() => {
    if (active === null) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(active)}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  if (turns.length < 3) return null;

  return (
    <nav
      aria-label="Turns"
      className="pointer-events-none absolute inset-y-0 left-2 z-10 hidden items-center @4xl:flex"
    >
      <ol
        className="pointer-events-auto flex max-h-[min(60vh,32rem)] flex-col overflow-y-auto rounded-full bg-(--glass-inset-fill) py-2 [scrollbar-width:none]"
        ref={listRef}
      >
        {turns.map((turn) => (
          <li key={turn.id}>
            <RailMark
              current={turn.id === active}
              onJump={onJump}
              turn={turn}
            />
          </li>
        ))}
      </ol>
    </nav>
  );
}, sameRail);

const RailMark = memo(function RailMark({
  turn,
  current,
  onJump,
}: {
  turn: Turn;
  current: boolean;
  onJump: (turn: Turn) => void;
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger
        aria-current={current ? "true" : undefined}
        aria-label={turn.prompt}
        className="group flex h-3 w-8 cursor-pointer items-center rounded-xs px-2 outline-none focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
        data-slot="rail-mark"
        data-turn={turn.id}
        delay={0}
        onClick={() => onJump(turn)}
      >
        <span
          className={cn(
            // The mark grows by scale, not width: nothing is laid out again while it moves.
            "h-0.5 w-4 origin-left rounded-full transition-[scale,background-color] duration-fast ease-out motion-reduce:transition-none",
            current
              ? "bg-foreground"
              : "scale-x-[0.625] bg-foreground/25 group-hover:scale-x-100 group-hover:bg-muted-foreground group-focus-visible:scale-x-100",
          )}
        />
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner
          align="center"
          className="isolate z-50"
          side="right"
          sideOffset={8}
        >
          <TooltipPrimitive.Popup
            className="liquid-float liquid-pop w-80 rounded-card p-4"
            data-slot="rail-preview"
          >
            <p className="truncate font-medium text-sm">{turn.prompt}</p>
            {turn.reply ? (
              <p className="mt-1 line-clamp-3 text-muted-foreground text-sm">
                {turn.reply}
              </p>
            ) : null}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}, sameMark);

function sameMark(
  a: { turn: Turn; current: boolean; onJump: (turn: Turn) => void },
  b: { turn: Turn; current: boolean; onJump: (turn: Turn) => void },
): boolean {
  return (
    a.current === b.current && a.onJump === b.onJump && sameTurn(a.turn, b.turn)
  );
}
