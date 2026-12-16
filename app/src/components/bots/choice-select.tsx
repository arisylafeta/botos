import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

/**
 * One choice among a few, at the end of a settings row: the app's `ui/select` at a row's 32px,
 * opening under its trigger and ticking the current answer. Choosing closes it and writes.
 *
 * `options` maps each value to its words, in the order they are listed.
 */
export function ChoiceSelect<T extends string>({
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
  return (
    <Select
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null && next !== value) onValueChange(next as T);
      }}
      value={value}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        className={cn("max-w-44 sm:max-w-64", className)}
        size="sm"
      >
        <SelectValue className="truncate">{options[value]}</SelectValue>
      </SelectTrigger>
      <SelectContent
        align="end"
        alignItemWithTrigger={false}
        className="w-auto min-w-(--anchor-width)"
      >
        {(Object.keys(options) as T[]).map((option) => (
          <SelectItem key={option} value={option}>
            {options[option]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
