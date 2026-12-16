import { IconDots } from "@tabler/icons-react";
import { useRouter } from "@tanstack/react-router";
import type * as React from "react";
import { GLASS_MENU_VEIL } from "@/components/bots/liquid";
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuTrigger,
} from "@/components/liquid-glass/glass-dropdown-menu";
import { Button } from "@/components/ui/button";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

export type RowAction = {
  /** A verb or two: "Open", "Stop", "Disconnect". */
  label: string;
  /** What it says while it runs: "Stopping…". */
  pendingLabel?: string;
  pending?: boolean;
  disabled?: boolean;
  /** Takes something away (Disconnect, Remove): red words, never a red fill. */
  destructive?: boolean;
  onSelect?: () => void;
  /** A router `<Link … />` for an action that goes somewhere instead. */
  link?: React.ReactElement;
};

/**
 * What can be done to one row, kept together and out of the title's way.
 *
 * On a wide screen: one quiet capsule holding the actions side by side, so two buttons read as one
 * group at the row's end. On a phone: a single "more" button whose glass opens into the list (the
 * kit's dropdown menu), so a row never wraps into loose buttons under its title.
 *
 * `label` names the group for assistive technology: "Actions for Daily overdue check".
 */
export function RowActions({
  actions,
  className,
  label,
}: {
  actions: RowAction[];
  className?: string;
  label: string;
}) {
  const theme = useGlassTheme();
  const router = useRouter();
  if (actions.length === 0) return null;
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a group of two buttons is not a fieldset of form fields. */}
      <div
        aria-label={label}
        className={cn(
          "flex shrink-0 items-center gap-0.5 rounded-full bg-inset p-0.5 max-sm:hidden",
          className,
        )}
        data-slot="row-actions"
        role="group"
      >
        {actions.map((action) => (
          <Button
            aria-busy={action.pending || undefined}
            className={cn(
              "h-7 rounded-full px-3 hover:bg-(--glass-card-fill) hover:shadow-glass-1",
              action.destructive && "text-destructive hover:text-destructive",
            )}
            disabled={action.disabled || action.pending}
            key={action.label}
            onClick={action.link ? undefined : action.onSelect}
            render={action.link}
            size="sm"
            variant="ghost"
          >
            {action.pending
              ? (action.pendingLabel ?? action.label)
              : action.label}
          </Button>
        ))}
      </div>
      <div className={cn("shrink-0 sm:hidden", className)}>
        {/* A canvas reads the theme when it mounts. */}
        <GlassDropdownMenu key={theme} tempo="quick">
          <GlassDropdownMenuTrigger
            aria-label={label}
            className="size-10! px-0! text-foreground!"
          >
            <IconDots aria-hidden className="size-4" stroke={1.75} />
          </GlassDropdownMenuTrigger>
          <GlassDropdownMenuContent align="end" className={GLASS_MENU_VEIL}>
            {actions.map((action) => (
              <GlassDropdownMenuItem
                destructive={action.destructive}
                disabled={action.disabled || action.pending}
                key={action.label}
                onSelect={() => {
                  if (action.link) {
                    void router.navigate(action.link.props as never);
                    return;
                  }
                  action.onSelect?.();
                }}
              >
                {action.pending
                  ? (action.pendingLabel ?? action.label)
                  : action.label}
              </GlassDropdownMenuItem>
            ))}
          </GlassDropdownMenuContent>
        </GlassDropdownMenu>
      </div>
    </>
  );
}
