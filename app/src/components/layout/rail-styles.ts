/**
 * The geometry Admin's and Settings' rails share, so moving between the two never shifts a row.
 * Compact macOS System Settings proportions: a 44px header, 30px rows, 11px group labels.
 */

/** The header that holds Back to app. */
export const RAIL_HEADER = "h-11 justify-center px-2 py-0";

/** Every row, Back to app included. */
export const RAIL_ROW =
  "h-[30px] gap-2.5 rounded-[8px] px-2.5 font-medium text-[13px] hover:bg-foreground/[0.05] active:bg-foreground/[0.08] [&_svg]:size-4";

/** The page you are on: the selected fill and its mark at full strength. */
export const RAIL_ACTIVE =
  "bg-[var(--surface-selected,var(--sidebar-accent))] text-foreground hover:bg-[var(--surface-selected,var(--sidebar-accent))] [&_svg]:text-foreground";

/** A group of rows. */
export const RAIL_GROUP = "px-2 py-1.5";

/** A group's heading. */
export const RAIL_GROUP_LABEL =
  "h-6 px-2.5 font-semibold text-[11px] text-muted-foreground/75 tracking-[0.01em]";

/** The list inside a group: 2px between rows. */
export const RAIL_MENU = "gap-0.5";

/** A row's mark. Pair with `stroke={RAIL_ICON_STROKE}`. */
export const RAIL_ICON = "size-4 shrink-0 text-muted-foreground";
export const RAIL_ICON_STROKE = 1.75;

/** A count beside a row. */
export const RAIL_BADGE = "tabular-nums";
