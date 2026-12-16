import { IconSelector } from "@tabler/icons-react";
import { GLASS_MENU_VEIL } from "@/components/bots/liquid";
import {
  GlassMenu,
  GlassMenuContent,
  GlassMenuRadioGroup,
  GlassMenuRadioItem,
  GlassMenuTrigger,
} from "@/components/liquid-glass/glass-menu";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { cn } from "@/lib/utils";

/**
 * One choice among a few, at the end of a settings row, on the kit's glass menu: the button's own
 * glass grows into the list and the choice is ticked. Choosing closes it, as a select does.
 *
 * `options` maps each value to its words, in the order they are listed. For up to about six short
 * options; a long or searchable list is a `ui/select` or a combobox.
 */
export function GlassChoice<T extends string>({
  "aria-label": ariaLabel,
  className,
  disabled = false,
  onValueChange,
  options,
  value,
}: {
  "aria-label": string;
  className?: string;
  disabled?: boolean;
  onValueChange: (value: T) => void;
  options: Record<T, string>;
  value: T;
}) {
  const theme = useGlassTheme();
  return (
    // A canvas reads the theme when it mounts.
    <GlassMenu key={theme} tempo="quick">
      <GlassMenuTrigger
        aria-label={`${ariaLabel}: ${options[value]}`}
        // A row's control, so the row's 36px and words rather than the kit's 48px button.
        className={cn(
          "h-9! max-w-[58vw] gap-1.5! px-3.5! font-medium! text-foreground! text-sm! sm:max-w-64",
          className,
        )}
        disabled={disabled}
      >
        <span className="truncate">{options[value]}</span>
        <IconSelector
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
          stroke={1.75}
        />
      </GlassMenuTrigger>
      <GlassMenuContent align="end" className={GLASS_MENU_VEIL}>
        <GlassMenuRadioGroup
          onValueChange={(next) => {
            if (next !== value) onValueChange(next as T);
          }}
          value={value}
        >
          {(Object.keys(options) as T[]).map((option) => (
            <GlassMenuRadioItem closeOnSelect key={option} value={option}>
              {options[option]}
            </GlassMenuRadioItem>
          ))}
        </GlassMenuRadioGroup>
      </GlassMenuContent>
    </GlassMenu>
  );
}
