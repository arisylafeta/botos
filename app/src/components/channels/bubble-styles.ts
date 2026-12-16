/**
 * How a person's own message is drawn, in every conversation.
 *
 * A soft tint of the accent on the card colour (mixed in oklab: in oklch the hue swings through
 * pink on its way to a near-white card): it reads as "mine" in both themes and every skin
 * without being a block of the primary colour, which is spent on the send button. The corner
 * nearest the edge it hangs from is tighter, so a run of them reads as spoken from that side.
 *
 * The fill, edge and light are `.chat-bubble-mine` (chat-liquid.css), written outside the cascade
 * layers because `ui/bubble` sets its variant's fill from the parent with a selector that outranks
 * a class on the content. Filed with A (STATUS.md, Requests to A) as a `mine` variant; this goes
 * when that lands.
 */
import "./chat-liquid.css";

export const MINE_BUBBLE =
  "chat-bubble-mine rounded-card! rounded-br-xs! px-3.5! py-2! text-base! leading-[1.6]!";

/** Somebody else's message in a group: a plain card on the panel, tight corner on their side. */
export const THEIRS_BUBBLE =
  "rounded-card! rounded-bl-xs! border-hairline! bg-(--glass-card-fill)! px-3.5! py-2! text-base! leading-[1.6]! text-foreground! shadow-glass-1";

/**
 * What Streamdown draws inside a Bot's prose, on the liquid surfaces.
 *
 * Streamdown ships its own classes on these parts (a `bg-sidebar` box with a 1px border for a table
 * or a code block, a filled header row, `rounded` inline code). They are addressed by the
 * `data-streamdown` names it puts on them, from the element that wraps the prose, so the same skin
 * holds wherever a Bot's markdown is drawn in a conversation: a table or a code block is a card
 * with one inset body, its header is quiet text, and the rules between rows are hairlines.
 */
// Written out in full: Tailwind finds class names by reading this file, so none may be assembled.
const STREAMDOWN_SKIN = [
  // A table: a card, its grid inset inside it, header as quiet text, hairlines between rows.
  "[&_[data-streamdown=table-wrapper]]:my-3 [&_[data-streamdown=table-wrapper]]:gap-1 [&_[data-streamdown=table-wrapper]]:rounded-card [&_[data-streamdown=table-wrapper]]:border-hairline [&_[data-streamdown=table-wrapper]]:bg-(--glass-card-fill) [&_[data-streamdown=table-wrapper]]:p-1.5 [&_[data-streamdown=table-wrapper]]:shadow-glass-1",
  "[&_[data-streamdown=table-wrapper]>div:first-child]:h-7 [&_[data-streamdown=table-wrapper]>div:first-child]:px-1",
  // On a phone the header's Copy, Download and Full screen buttons are 44px targets, not 22px icons
  // (only those three: the menus Copy and Download open are buttons a level deeper).
  "max-md:[&_[data-streamdown=table-wrapper]>div:first-child]:h-11 max-md:[&_[data-streamdown=table-wrapper]>div:first-child]:gap-0 max-md:[&_[data-streamdown=table-wrapper]>div:first-child]:px-0",
  "max-md:[&_[data-streamdown=table-wrapper]>div:first-child>button]:flex max-md:[&_[data-streamdown=table-wrapper]>div:first-child>button]:size-11 max-md:[&_[data-streamdown=table-wrapper]>div:first-child>button]:items-center max-md:[&_[data-streamdown=table-wrapper]>div:first-child>button]:justify-center",
  "max-md:[&_[data-streamdown=table-wrapper]>div:first-child>div>button]:flex max-md:[&_[data-streamdown=table-wrapper]>div:first-child>div>button]:size-11 max-md:[&_[data-streamdown=table-wrapper]>div:first-child>div>button]:items-center max-md:[&_[data-streamdown=table-wrapper]>div:first-child>div>button]:justify-center",
  "[&_[data-streamdown=table-wrapper]>div:last-child]:rounded-[8px] [&_[data-streamdown=table-wrapper]>div:last-child]:border-0 [&_[data-streamdown=table-wrapper]>div:last-child]:bg-inset",
  "[&_[data-streamdown=table]]:divide-hairline [&_[data-streamdown=table-body]]:divide-hairline [&_[data-streamdown=table-header]]:bg-transparent",
  "[&_[data-streamdown=table-header-cell]]:px-3 [&_[data-streamdown=table-header-cell]]:font-medium [&_[data-streamdown=table-header-cell]]:text-muted-foreground [&_[data-streamdown=table-header-cell]]:text-xs",
  "[&_[data-streamdown=table-cell]]:px-3 [&_[data-streamdown=table-cell]]:tabular-nums",
  // A fenced code block: the same card, the code inset in it.
  "[&_[data-streamdown=code-block]]:my-3 [&_[data-streamdown=code-block]]:gap-1 [&_[data-streamdown=code-block]]:rounded-card [&_[data-streamdown=code-block]]:border-hairline [&_[data-streamdown=code-block]]:bg-(--glass-card-fill) [&_[data-streamdown=code-block]]:p-1.5 [&_[data-streamdown=code-block]]:shadow-glass-1",
  "[&_[data-streamdown=code-block-header]]:px-1.5",
  "[&_[data-streamdown=code-block-body]]:rounded-[8px] [&_[data-streamdown=code-block-body]]:border-0 [&_[data-streamdown=code-block-body]]:bg-inset",
  // Inline code, a quote, a rule.
  "[&_[data-streamdown=inline-code]]:rounded-xs [&_[data-streamdown=inline-code]]:bg-inset [&_[data-streamdown=inline-code]]:text-[0.8125rem]",
  "[&_[data-streamdown=blockquote]]:border-hairline [&_[data-streamdown=blockquote]]:text-muted-foreground [&_[data-streamdown=horizontal-rule]]:border-hairline",
  // The small buttons Streamdown puts on a table or a code block.
  "[&_[data-streamdown=table-wrapper]_button]:rounded-xs [&_[data-streamdown=table-wrapper]_button]:outline-none [&_[data-streamdown=table-wrapper]_button]:focus-visible:ring-[3px] [&_[data-streamdown=table-wrapper]_button]:focus-visible:ring-(--focus-ring)",
  "[&_[data-streamdown=code-block]_button]:rounded-xs [&_[data-streamdown=code-block]_button]:outline-none [&_[data-streamdown=code-block]_button]:focus-visible:ring-[3px] [&_[data-streamdown=code-block]_button]:focus-visible:ring-(--focus-ring)",
].join(" ");

/** A Bot's prose, which has no bubble: the reading size and line of the transcript. */
export const BOT_PROSE = `text-base! leading-[1.6]! ${STREAMDOWN_SKIN}`;

/** A small tag set inside a sentence: which app a message came through, which skill it used. */
export const INLINE_TAG =
  "inline-flex items-center gap-1 rounded-xs bg-foreground/8 px-1.5 py-0.5 align-middle font-medium text-foreground/80 text-xs";
