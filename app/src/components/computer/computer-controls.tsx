import { IconDeviceDesktop } from "@tabler/icons-react";
import { useEffect, useRef } from "react";
import { HEADER_GLASS } from "@/components/channels/conversation-header";
import { GlassIconButton } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { useComputerControl } from "@/lib/computers/use-control";
import { cn } from "@/lib/utils";

/** The same ownership action appears in chat, the computer sidebar, and the full-size viewer. */
export function ComputerControlButton({
  computerId,
  onTakeControl,
  prominent = false,
  compact = false,
  darkSurface = false,
  problemElsewhere = false,
}: {
  computerId: string;
  onTakeControl?: () => void;
  /** Take control drawn high-contrast rather than quiet glass: primary action on the viewport. */
  prominent?: boolean;
  /** Tighter pill sizing for inline 36px browser/terminal chrome bars. */
  compact?: boolean;
  /** High-contrast styling for always-dark surfaces (e.g. Terminal footer) in both themes. */
  darkSurface?: boolean;
  /**
   * The caller says the problem itself, in its own status line beside this button.
   */
  problemElsewhere?: boolean;
}) {
  const { control, busy, problem, change, someoneElse } =
    useComputerControl(computerId);
  // Someone else's wheel is not the person's to hand back, and not theirs to take from under them either.
  const human = control?.holder === "human" && !someoneElse;
  return (
    <div className="flex shrink-0 flex-col items-start gap-1">
      <Button
        aria-busy={busy || control?.transitioning}
        className={cn(
          "rounded-full font-medium",
          compact ? "h-6.5 px-2.5 text-[11.5px]" : "h-7.5 px-3 text-xs",
          human
            ? "border-warning/30 bg-warning/15 text-warning hover:bg-warning/25"
            : darkSurface
              ? "border-white/15 bg-white/10 text-white hover:bg-white/16 hover:text-white"
              : !prominent &&
                "border-foreground/12 bg-foreground/[0.04] text-foreground hover:bg-foreground/[0.08]",
        )}
        disabled={busy || !control || control.transitioning || someoneElse}
        onClick={async () => {
          if (await change?.(human ? "release" : "take")) {
            if (!human) onTakeControl?.();
          }
        }}
        size="sm"
        variant={human ? "outline" : prominent ? "default" : "outline"}
      >
        {human ? "Hand back" : "Take control"}
      </Button>
      {control?.transitioning && !problemElsewhere ? (
        <span className="text-muted-foreground text-xs" role="status">
          Finishing the current action…
        </span>
      ) : null}
      {problem && !problemElsewhere ? (
        <span
          className={cn(
            "max-w-64 text-xs",
            darkSurface ? "text-red-400" : "text-destructive",
          )}
          role="alert"
        >
          {problem}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The header's way into the Computer: an icon that opens and closes it, with a dot when the
 * Computer wants the person. Taking and handing back control happen inside the Computer, where the
 * person can see what they are taking over; the Computer opens itself once for each new prompt.
 */
export function ComputerChatControls({
  computerId,
  noComputers = false,
  open,
  onOpenChange,
}: {
  computerId?: string;
  /**
   * This OpenBot has no computers for Bots (`useNoBotComputers`). The icon stays, because the
   * Computer it opens is where a person is told so, but nobody can hold a wheel that isn't there,
   * so who has control is not read: the server refuses it, once a second, for as long as a
   * conversation is open.
   */
  noComputers?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { control, someoneElse } = useComputerControl(
    computerId ?? "",
    Boolean(computerId) && !noComputers,
  );
  const needsYou = Boolean(
    control &&
      (control.requested ||
        (control.holder === "human" && !someoneElse) ||
        control.recoveryRequired ||
        control.secretWanted !== undefined),
  );
  const promptKey = needsYou
    ? `${computerId}:${control?.secretWanted ?? control?.request?.id ?? "human"}`
    : null;
  const shownPrompt = useRef<string | null>(null);
  useEffect(() => {
    if (shownPrompt.current === promptKey) return;
    shownPrompt.current = promptKey;
    // Surface each new prompt once; closing the Computer remains a real dismissal.
    if (promptKey) onOpenChange(true);
  }, [promptKey, onOpenChange]);
  return (
    <GlassIconButton
      aria-expanded={open}
      aria-label={open ? "Close Computer" : "Open Computer"}
      /*
       * When the Computer wants the person the whole button says so: the glass takes the warning
       * tint and the icon its colour. It used to be a dot perched on the icon's corner, which read
       * as a speck on a 32px control and said nothing to somebody who does not see colour well; the
       * tinted glass is a different shape of light. The mark's name stays for screen readers.
       */
      className={cn(
        needsYou ? "bg-warning/20 text-warning" : HEADER_GLASS,
        open && !needsYou ? "text-foreground" : null,
      )}
      disabled={!computerId}
      icon={
        <span className="relative grid place-items-center">
          <IconDeviceDesktop className="size-4.5" stroke={1.75} />
          {needsYou ? (
            <span aria-label="Needs you" className="sr-only" role="img" />
          ) : null}
        </span>
      }
      // The glass reads its colour when it mounts. Tinted either way: the header is over a flat
      // panel, where clear glass has nothing to bend.
      key={needsYou ? "needs-you" : "idle"}
      material="tinted"
      onClick={() => onOpenChange(!open)}
    />
  );
}
