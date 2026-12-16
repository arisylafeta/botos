import { IconDots } from "@tabler/icons-react";
import {
  type ComponentType,
  createContext,
  type ReactElement,
  type ReactNode,
  useContext,
  useId,
} from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

type Mode = "inline" | "menu";
const ModeContext = createContext<Mode>("inline");

export interface RowActionsProps {
  /** What the menu is for, read aloud on its "…" button: "Actions for Ada Lovelace". */
  label: string;
  /**
   * When the actions fold into one "…" menu. `mobile` (default): below 768px, where three loose
   * buttons would wrap under the title. `always`: a row with more than two actions, or a dense
   * table. `never`: a single action that must stay a button.
   */
  collapse?: "mobile" | "always" | "never";
  className?: string;
  /** `RowAction`s. Anything else (a `Switch`, a `Pill`) stays in the row beside the menu. */
  children: ReactNode;
}

/**
 * The actions at the end of a row, grouped so they never crowd the title.
 *
 * On a desktop they are quiet 32px buttons, 8px apart. On a phone they fold into one "…" button
 * that opens a menu, so a row keeps its title and one control however many things can be done to
 * it. Write each action once as a `RowAction`; this decides which of the two it is drawn as.
 */
export function RowActions({
  label,
  collapse = "mobile",
  className,
  children,
}: RowActionsProps) {
  const mobile = useIsMobile();
  const menu = collapse === "always" || (collapse === "mobile" && mobile);

  if (!menu) {
    return (
      <ModeContext.Provider value="inline">
        <div
          className={cn("flex shrink-0 items-center gap-2", className)}
          data-slot="row-actions"
        >
          {children}
        </div>
      </ModeContext.Provider>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={label}
            className={cn(
              "shrink-0 text-muted-foreground hover:text-foreground max-md:size-10",
              className,
            )}
            data-slot="row-actions"
            size="icon-sm"
            variant="ghost"
          />
        }
      >
        <IconDots />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <ModeContext.Provider value="menu">{children}</ModeContext.Provider>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface RowActionProps {
  icon?: ComponentType<{ className?: string }>;
  /** Red words: removes or revokes something. */
  tone?: "default" | "destructive";
  disabled?: boolean;
  onSelect?: () => void;
  /** Draw the action as something else, a router `<Link>` for one that navigates. */
  render?: ReactElement;
  /** The verb, in the row's own words: "Edit", "Remove". */
  children: ReactNode;
}

/** One thing that can be done to a row. A button on a desktop, a menu item inside a folded menu. */
export function RowAction({
  icon: Icon,
  tone = "default",
  disabled,
  onSelect,
  render,
  children,
}: RowActionProps) {
  const mode = useContext(ModeContext);

  if (mode === "menu") {
    return (
      <DropdownMenuItem
        className="min-h-10"
        disabled={disabled}
        nativeButton={render ? false : undefined}
        onClick={onSelect}
        render={render}
        variant={tone}
      >
        {Icon ? <Icon /> : null}
        {children}
      </DropdownMenuItem>
    );
  }

  return (
    <Button
      disabled={disabled}
      onClick={onSelect}
      render={render}
      size="sm"
      variant={tone === "destructive" ? "destructive" : "ghost"}
    >
      {Icon ? <Icon /> : null}
      {children}
    </Button>
  );
}

export interface SwitchFieldProps
  extends Omit<React.ComponentProps<typeof Switch>, "aria-label"> {
  /** What the switch turns on, in a word or two: "Active", "Can approve". */
  label: string;
  /**
   * `always` shows the words beside the switch. `mobile` (default) shows them only below 768px,
   * where the column heading that named the switch on a desktop is gone; above it the label is
   * still read aloud.
   */
  show?: "always" | "mobile";
  className?: string;
}

/**
 * A switch that says what it is. A bare switch at the end of a row is a riddle on a phone; this
 * puts its name beside it there, and keeps the name for a screen reader everywhere.
 */
export function SwitchField({
  label,
  show = "mobile",
  className,
  ...rest
}: SwitchFieldProps) {
  const id = useId();
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-2.5", className)}
      data-slot="switch-field"
    >
      <Switch aria-labelledby={id} {...rest} />
      <span
        className={cn(
          "select-none text-muted-foreground text-xs max-md:text-sm",
          show === "mobile" && "md:sr-only",
        )}
        id={id}
      >
        {label}
      </span>
    </span>
  );
}
