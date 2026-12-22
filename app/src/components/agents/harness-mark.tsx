import type { ReactNode } from "react";
import { markFor } from "@/lib/marks";
import { cn } from "@/lib/utils";

/**
 * A framework's own mark, beside its name.
 *
 * Draws nothing when the brand has no mark, and `shared/marks/README.md` is explicit about why
 * nothing is drawn to fill the gap: a monogram we drew would read as the vendor's own, which is the
 * thing a trade mark holder actually objects to. The caller draws the name either way, so a row
 * without a mark is not a lesser one.
 *
 * Decorative, always: `alt=""` and `aria-hidden`, because the name is already there in text and a
 * screen reader announcing "LangGraph LangGraph" is worse than one announcing it once.
 */
/** The column every row reserves, marked or not, so the names beside it line up. */
export const MARK_TILE = "size-5 shrink-0";

export function HarnessMark({
  id,
  name,
  className,
}: {
  id: string | null;
  name: string;
  /** A smaller tile where the row is smaller, such as the model picker's. Merged over the default. */
  className?: string;
}) {
  const uri = markFor(id);
  /*
   * An empty box of the same size, not nothing. A row with no mark ("An agent you already run", or
   * a brand that publishes none) in a collapsed box started its name a tile's width to the left of
   * the rest — a ragged list rather than a row without artwork. Reserving the column draws no mark and invents none, which is
   * what the README forbids; it only keeps the names in line.
   */
  if (!uri)
    return <span aria-hidden="true" className={cn(MARK_TILE, className)} />;
  return (
    /*
     * ON A WHITE TILE IN DARK MODE, BECAUSE SOME MARKS DISAPPEAR WITHOUT ONE. A mark drawn in
     * `currentColor` (Antigravity, Mastra, OpenAI, half of Strands) cannot see the page's text
     * colour from inside an `<img>`, so it is always black; LangGraph and CrewAI are drawn in fixed
     * dark colours. All of them read on white, so dark mode gives every mark a white tile rather
     * than recolouring anybody's artwork, which `shared/marks/README.md` rules out.
     */
    <img
      alt=""
      aria-hidden="true"
      className={cn(
        MARK_TILE,
        "rounded-[6px] dark:bg-white dark:p-0.5",
        className,
      )}
      data-mark={name}
      decoding="async"
      // Intrinsic size up front, so the row never reflows while the mark decodes.
      height={20}
      src={uri}
      width={20}
    />
  );
}

/**
 * A mark on a 32px plate, for a tile somebody picks: the size of the icon tile beside any other
 * option, so a list that mixes marks and icons keeps one column.
 *
 * The plate is the page's own background in light and white in dark, for the reason given above:
 * the marks are drawn for a white ground. The mark inside gives up its own white tile, so there is
 * one plate and not a tile inside a tile. `fallback` is drawn where the brand has no mark.
 */
export function MarkPlate({
  id,
  name,
  fallback = null,
}: {
  id: string | null;
  name: string;
  fallback?: ReactNode;
}) {
  if (!markFor(id)) return fallback;
  return (
    <span
      aria-hidden="true"
      className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-background shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_8%,transparent)] dark:bg-white dark:shadow-none"
    >
      <HarnessMark
        className="rounded-none dark:bg-transparent dark:p-0"
        id={id}
        name={name}
      />
    </span>
  );
}
