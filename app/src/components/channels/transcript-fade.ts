/**
 * The transcript's soft edges: the newest lines fade in under the header and out above the
 * composer instead of meeting a rule. A mask on the scroller, so it costs one compositing layer and
 * no extra elements, and it follows the scroller however the panel is resized.
 *
 * Only ever on the scroller. A mask makes its element the containing block for `position: fixed`
 * descendants, and the composer's `@` menu is one (see `DictationSurface`); nothing fixed is drawn
 * inside the transcript, whose lightbox goes through a portal.
 */
export const TRANSCRIPT_FADE =
  "[mask-image:linear-gradient(to_bottom,transparent,black_1.25rem,black_calc(100%-1rem),transparent)]";
