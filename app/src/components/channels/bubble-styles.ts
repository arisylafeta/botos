/**
 * How a person's own message is drawn, in every conversation.
 *
 * A soft tint of the accent on the card colour: it reads as "mine" in both themes and every skin
 * without being a block of the primary colour, which is spent on the send button. The corner
 * nearest the edge it hangs from is tighter, so a run of them reads as spoken from that side.
 *
 * Marked important because `ui/bubble` sets its variant's fill from the parent with a selector that
 * outranks a class on the content. Filed with A (STATUS.md, Requests to A) as a `mine` variant;
 * this goes when that lands.
 */
export const MINE_BUBBLE =
  "rounded-card! rounded-br-xs! border-hairline! bg-[color-mix(in_oklch,var(--ring)_13%,var(--card))]! px-3.5! py-2! text-base! leading-[1.6]! text-foreground! dark:bg-[color-mix(in_oklch,var(--ring)_22%,var(--card))]!";

/** Somebody else's message in a group: a plain card on the panel, tight corner on their side. */
export const THEIRS_BUBBLE =
  "rounded-card! rounded-bl-xs! border-hairline! bg-(--glass-card-fill)! px-3.5! py-2! text-base! leading-[1.6]! text-foreground! shadow-glass-1";

/** A Bot's prose, which has no bubble: the reading size and line of the transcript. */
export const BOT_PROSE = "text-base! leading-[1.6]!";

/** A small tag set inside a sentence: which app a message came through, which skill it used. */
export const INLINE_TAG =
  "inline-flex items-center gap-1 rounded-xs bg-foreground/8 px-1.5 py-0.5 align-middle font-medium text-foreground/80 text-xs";
