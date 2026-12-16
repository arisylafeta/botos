/**
 * The transcript's soft edges: the newest lines fade in under the header and out above the
 * composer instead of meeting a rule. A mask on the scroller, so it costs one compositing layer and
 * no extra elements, and it follows the scroller however the panel is resized.
 *
 * The top edge is 3rem, deeper than the foot: a conversation opens scrolled to its end, and when it
 * is only a little taller than the pane the Bot's 96px orb at its top is half under the header. A
 * 1.25rem fade cut that orb and its halo with a hard, smeared edge; this one fades it out whole.
 *
 * Only ever on the scroller. A mask makes its element the containing block for `position: fixed`
 * descendants, and the composer's `@` menu is one (see `DictationSurface`); nothing fixed is drawn
 * inside the transcript, whose lightbox goes through a portal.
 */
export const TRANSCRIPT_FADE =
  "[mask-image:linear-gradient(to_bottom,transparent,black_3rem,black_calc(100%-1rem),transparent)]";
