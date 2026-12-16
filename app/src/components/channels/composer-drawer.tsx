import type { ReactNode } from "react";

/**
 * What a Bot is waiting on, held just above the box the answer is typed in.
 *
 * A card of its own with the composer's radius and an 8px gap, so the two read as one stack
 * without one being tucked behind the other: the old tray was a tab with no bottom edge, docked
 * under the composer's top border.
 */
export function ComposerDrawer({ children }: { children: ReactNode }) {
  return (
    <div
      className="liquid-card liquid-enter mb-2 overflow-hidden rounded-card"
      data-slot="composer-drawer"
    >
      {children}
    </div>
  );
}
