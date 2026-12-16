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
  problemElsewhere = false,
}: {
  computerId: string;
  onTakeControl?: () => void;
  /** Take control drawn solid rather than outlined: where it is the one action offered, over the Bot's screen. */
  prominent?: boolean;
  /**
   * The caller says the problem itself, in its own status line beside this button. The strip over
   * the Bot's screen is one row tall: a second line under the button covered the screen's own words.
   */
  problemElsewhere?: boolean;
}) {
  const { control, busy, problem, change, someoneElse } =
    useComputerControl(computerId);
  // Someone else's wheel is not the person's to hand back, and not theirs to take from under them either.
  const human = control?.holder === "human" && !someoneElse;
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        size="sm"
        variant={human || prominent ? "default" : "outline"}
        disabled={busy || !control || control.transitioning || someoneElse}
        aria-busy={busy || control?.transitioning}
        onClick={async () => {
          if (await change?.(human ? "release" : "take")) {
            if (!human) onTakeControl?.();
          }
        }}
      >
        {human ? "Hand back" : "Take control"}
      </Button>
      {control?.transitioning ? (
        <span className="text-xs text-muted-foreground" role="status">
          Finishing the current action…
        </span>
      ) : null}
      {problem && !problemElsewhere ? (
        <span className="max-w-64 text-xs text-destructive" role="alert">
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
