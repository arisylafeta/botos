import { useEffect, useRef } from "react";
import { type GlassTabOption, GlassTabs } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

/**
 * A form's answer among two or three, as the kit's tabs with the travelling lens: New routine's
 * It should and Starts. Drawn as `SegmentedTabs` (`components/liquid`) draws a view switch, with
 * what a form field needs on top and that wrapper does not take: it stacks on a phone, where three
 * long answers do not fit side by side, it says when its answer breaks a rule, and it locks.
 *
 * The kit's control is a `radiogroup` named by `aria-label`. It forwards nothing else, so the
 * field's `id`, `aria-invalid` and `aria-describedby` are written onto that element here.
 */
export function ChoiceTabs<T extends string>({
  "aria-label": ariaLabel,
  className,
  describedBy,
  disabled = false,
  id,
  invalid = false,
  onValueChange,
  options,
  stackOnPhone = false,
  value,
}: {
  "aria-label": string;
  className?: string;
  /** The id of the message that says what is wrong with the answer. */
  describedBy?: string;
  /** Shown, not changed: the form is locked after a save. */
  disabled?: boolean;
  id?: string;
  invalid?: boolean;
  onValueChange: (value: T) => void;
  options: readonly GlassTabOption<T>[];
  /** One answer per line under 768px, for answers too long to sit side by side there. */
  stackOnPhone?: boolean;
  value: T;
}) {
  const theme = useGlassTheme();
  const phone = useIsMobile();
  const stacked = stackOnPhone && phone;
  const wrapper = useRef<HTMLDivElement>(null);

  // The group is the kit's element. Rewritten after each draw: a theme or layout switch remounts it.
  useEffect(() => {
    const group = wrapper.current?.querySelector('[role="radiogroup"]');
    if (!group) return;
    const set = (name: string, text: string | undefined) => {
      if (text === undefined) group.removeAttribute(name);
      else group.setAttribute(name, text);
    };
    set("id", id);
    set("aria-invalid", invalid ? "true" : undefined);
    set("aria-describedby", describedBy);
    set("aria-disabled", disabled ? "true" : undefined);
  });

  return (
    <div
      className={cn(
        "max-w-full",
        stacked ? "w-full" : "w-fit",
        // The ring of a field whose answer breaks a rule, on the control's own outline.
        invalid &&
          "rounded-[24px] ring-2 ring-destructive/40 has-[[aria-orientation=horizontal]]:rounded-full",
        disabled && "pointer-events-none opacity-50",
        className,
      )}
      data-slot="choice-tabs"
      inert={disabled}
      ref={wrapper}
    >
      <GlassTabs<T>
        aria-label={ariaLabel}
        // Tokens only, as `SegmentedTabs` draws its track and lens. Important, because the kit
        // writes its own track fill on the same element.
        className={cn("bg-inset!", stacked && "flex w-full")}
        // The lens a little lighter than the track in the dark, where the card's own fill is as
        // dark as the track and the answer chosen was told by its words alone.
        highlightClassName="bg-(--glass-card-fill) shadow-glass-1 dark:bg-[color-mix(in_oklch,var(--foreground)_14%,transparent)]"
        // A canvas reads the theme when it mounts, and the lens its direction.
        key={`${theme}-${stacked ? "stacked" : "row"}`}
        onValueChange={onValueChange}
        options={options}
        orientation={stacked ? "vertical" : "horizontal"}
        size="lg"
        value={value}
      />
    </div>
  );
}
