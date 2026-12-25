/**
 * Shared frosted glass shell and circular control tokens for the unified
 * Home OS composer and Chat composer (desktop & mobile).
 */
export const COMPOSER_FROSTED_SHELL =
  "chat-glass chat-glass-focus rounded-[22px] border border-hairline shadow-lg [-webkit-tap-highlight-color:transparent] [&_button]:touch-manipulation";

export const COMPOSER_ICON_BTN =
  "size-8 rounded-full text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground";

export const COMPOSER_VOICE_BTN =
  "size-8 rounded-full bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/[0.1] hover:text-foreground active:scale-[0.97]";

export const COMPOSER_PRIMARY_BTN =
  "size-8 rounded-full bg-primary text-primary-foreground hover:opacity-90 active:scale-[0.97] disabled:bg-foreground/10 disabled:text-muted-foreground/60";

/**
 * 32px to look at, 44px to touch. Under 768px the control keeps its size and gains an invisible
 * margin of touch around it, so the row does not grow and a thumb still lands.
 */
export const COMPOSER_CONTROL_HIT =
  "relative max-md:after:absolute max-md:after:-inset-1.5 max-md:after:content-['']";

/** Shared spring for the mobile composer <-> bottom nav `layoutId="mobile-dock-shell"` morph. */
export const DOCK_MORPH_SPRING = {
  type: "spring",
  stiffness: 440,
  damping: 34,
  mass: 0.78,
} as const;
