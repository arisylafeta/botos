import type { ITheme } from "@xterm/xterm";

/**
 * Neutral dark terminal tuned to match Supabots' charcoal shell (`#0c0c0f`) in both light and dark
 * themes, using the workspace accent (`--ring`, `#3291FF`) for the cursor and selection tint.
 */
export const TERMINAL_THEME: ITheme = {
  background: "#0c0c0f",
  foreground: "#ececef",
  cursor: "#3291ff",
  cursorAccent: "#0c0c0f",
  selectionBackground: "#3291ff40",
  selectionInactiveBackground: "#3291ff20",
  black: "#18181d",
  red: "#f87171",
  green: "#4ade80",
  yellow: "#facc15",
  blue: "#60a5fa",
  magenta: "#c084fc",
  cyan: "#38bdf8",
  white: "#d4d4d8",
  brightBlack: "#6e6e78",
  brightRed: "#fca5a5",
  brightGreen: "#86efac",
  brightYellow: "#fde047",
  brightBlue: "#93c5fd",
  brightMagenta: "#d8b4fe",
  brightCyan: "#7dd3fc",
  brightWhite: "#fafafa",
};

/** The terminal's ground, for the frame around it. */
export const TERMINAL_BACKGROUND = TERMINAL_THEME.background as string;

/** The terminal's own text colours, for what is drawn around it without xterm.js: the chat's command blocks. */
export const TERMINAL_TEXT = {
  foreground: TERMINAL_THEME.foreground as string,
  muted: "#9a9aa3",
  prompt: TERMINAL_THEME.blue as string,
} as const;
