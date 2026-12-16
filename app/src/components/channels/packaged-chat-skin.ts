/**
 * The packaged chat (`CopilotChat`), dressed in OpenBot's tokens.
 *
 * The package scopes a token set of its own on every `[data-copilotkit]` element: a pure white or
 * near-black `--background`, greys with no hue, and a composer with its colours written in hex. On
 * the frosted panel that is an opaque slab in a different palette. This is put on the element that
 * wraps the chat. It first keeps OpenBot's own values under private names (the wrapper is outside
 * the package's scope, so `var(--foreground)` there is still ours), then hands them back to the
 * package under the names it reads, with a transparent background so the panel shows through. Last,
 * the composer: the same card, radius and send button as every other composer in the app.
 *
 * Every class is marked important because the package's stylesheet is not in a cascade layer, and
 * unlayered rules outrank Tailwind's utilities whatever their specificity. Written out in full:
 * Tailwind finds class names by reading this file, so none may be assembled.
 */
export const PACKAGED_CHAT_SKIN = [
  // OpenBot's tokens, kept under names the package does not touch.
  "[--ob-foreground:var(--foreground)] [--ob-card:var(--card)] [--ob-popover:var(--popover)] [--ob-popover-foreground:var(--popover-foreground)] [--ob-primary:var(--primary)] [--ob-primary-foreground:var(--primary-foreground)] [--ob-secondary:var(--secondary)] [--ob-secondary-foreground:var(--secondary-foreground)] [--ob-muted:var(--muted)] [--ob-muted-foreground:var(--muted-foreground)] [--ob-accent:var(--accent)] [--ob-accent-foreground:var(--accent-foreground)] [--ob-destructive:var(--destructive)] [--ob-ring:var(--ring)] [--ob-radius:var(--radius)]",
  // Handed back inside the package's scope.
  "[&_[data-copilotkit]]:[--background:transparent]! [&_[data-copilotkit]]:[--foreground:var(--ob-foreground)]! [&_[data-copilotkit]]:[--card:var(--ob-card)]! [&_[data-copilotkit]]:[--card-foreground:var(--ob-foreground)]! [&_[data-copilotkit]]:[--popover:var(--ob-popover)]! [&_[data-copilotkit]]:[--popover-foreground:var(--ob-popover-foreground)]!",
  "[&_[data-copilotkit]]:[--primary:var(--ob-primary)]! [&_[data-copilotkit]]:[--primary-foreground:var(--ob-primary-foreground)]! [&_[data-copilotkit]]:[--secondary:var(--ob-secondary)]! [&_[data-copilotkit]]:[--secondary-foreground:var(--ob-secondary-foreground)]! [&_[data-copilotkit]]:[--muted:var(--glass-inset-fill)]! [&_[data-copilotkit]]:[--muted-foreground:var(--ob-muted-foreground)]!",
  "[&_[data-copilotkit]]:[--accent:var(--surface-hover)]! [&_[data-copilotkit]]:[--accent-foreground:var(--ob-accent-foreground)]! [&_[data-copilotkit]]:[--destructive:var(--ob-destructive)]! [&_[data-copilotkit]]:[--border:var(--glass-hairline)]! [&_[data-copilotkit]]:[--input:var(--glass-hairline)]! [&_[data-copilotkit]]:[--ring:var(--ob-ring)]! [&_[data-copilotkit]]:[--radius:var(--ob-radius)]!",
  // The composer: the app's card, not a grey pill.
  "[&_[data-testid=copilot-chat-input]]:rounded-card! [&_[data-testid=copilot-chat-input]]:border! [&_[data-testid=copilot-chat-input]]:border-hairline! [&_[data-testid=copilot-chat-input]]:bg-(--glass-card-fill)! [&_[data-testid=copilot-chat-input]]:[box-shadow:var(--glass-highlight),var(--glass-shadow-2)]!",
  "[&_[data-testid=copilot-chat-textarea]]:text-base! [&_[data-testid=copilot-chat-textarea]]:text-(--ob-foreground)! [&_[data-testid=copilot-chat-textarea]]:placeholder:text-(--ob-muted-foreground)!",
  "[&_[data-testid=copilot-send-button]]:size-8! [&_[data-testid=copilot-send-button]]:rounded-full! [&_[data-testid=copilot-send-button]]:bg-(--ob-primary)! [&_[data-testid=copilot-send-button]]:text-(--ob-primary-foreground)! [&_[data-testid=copilot-send-button]]:disabled:opacity-50!",
  "[&_[data-testid=copilot-add-menu-button]]:size-8! [&_[data-testid=copilot-add-menu-button]]:rounded-full! [&_[data-testid=copilot-add-menu-button]]:text-(--ob-muted-foreground)! [&_[data-testid=copilot-add-menu-button]]:hover:bg-(--surface-hover)! [&_[data-testid=copilot-add-menu-button]]:hover:text-(--ob-foreground)!",
].join(" ");
