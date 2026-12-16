import { IconArrowUp, IconSparkles } from "@tabler/icons-react";
import { GlassIconButton } from "@/components/liquid";
import { surface } from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import { isComposing } from "@/lib/composing";
import { cn } from "@/lib/utils";

/**
 * The one-line question box Activity's Ask and "What would happen" share: a card with the question
 * in it and a round send button at its end, the shape of the chat composer, so it reads as somewhere
 * to ask and not as one more filter field.
 *
 * It sits inside the caller's `<form>`, which owns what a submit does. `send` is the button's name
 * ("Ask"); while `busy`, the button is disabled and says so to a screen reader.
 *
 * `primary` draws the send button in tinted glass, for a page whose only primary action this is.
 * A page with a primary action of its own leaves it off and gets a plain button.
 */
export function AskComposer({
  busy,
  className,
  label,
  maxLength,
  onChange,
  placeholder,
  primary = false,
  send = "Ask",
  value,
}: {
  busy: boolean;
  className?: string;
  /** The field's accessible name. */
  label: string;
  maxLength: number;
  onChange: (value: string) => void;
  placeholder: string;
  primary?: boolean;
  send?: string;
  value: string;
}) {
  const disabled = !value.trim() || busy;
  return (
    <div
      className={cn(
        surface.card,
        "flex h-11 flex-row items-center gap-2 py-1.5 pr-1.5 pl-3.5 transition-shadow duration-fast ease-out has-[input:focus-visible]:ring-(--focus-ring) has-[input:focus-visible]:ring-[3px]",
        className,
      )}
      data-slot="ask-composer"
    >
      <IconSparkles
        aria-hidden="true"
        className={cn(
          "size-4 shrink-0 text-muted-foreground",
          busy && "animate-pulse motion-reduce:animate-none",
        )}
      />
      <input
        aria-label={label}
        className="h-8 min-w-0 flex-1 text-ellipsis bg-transparent text-sm outline-none placeholder:text-ellipsis placeholder:text-muted-foreground"
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // A composing IME's Enter picks a word. It doesn't ask.
          if (event.key === "Enter" && isComposing(event))
            event.preventDefault();
        }}
        placeholder={placeholder}
        value={value}
      />
      {/* Glass only once there is something to send: faded tinted glass reads as a broken control. */}
      {primary && !disabled ? (
        <GlassIconButton
          aria-busy={busy}
          aria-label={send}
          className="bg-primary text-primary-foreground"
          disabled={disabled}
          icon={<IconArrowUp />}
          material="tinted"
          type="submit"
        />
      ) : (
        <Button
          aria-busy={busy}
          aria-label={send}
          disabled={disabled}
          size="icon-sm"
          type="submit"
          variant="secondary"
        >
          <IconArrowUp />
        </Button>
      )}
    </div>
  );
}
