import { IconSearch, IconX } from "@tabler/icons-react";
import { type ComponentProps, useRef } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface SearchFieldProps
  extends Omit<ComponentProps<"input">, "value" | "onChange" | "type"> {
  value: string;
  onValueChange: (value: string) => void;
  /** Accessible name of the clear button. */
  clearLabel?: string;
}

/**
 * Frosted search capsule: the shared frosted `<Input />` as a pill with a leading search glyph and
 * a clear button that appears once there is something to clear (focus returns to the field).
 */
export function SearchField({
  value,
  onValueChange,
  clearLabel = "Clear search",
  className,
  ...rest
}: SearchFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      className={cn("relative flex items-center", className)}
      data-slot="search-field"
    >
      <IconSearch
        aria-hidden
        className="pointer-events-none absolute left-3 z-10 size-4 text-muted-foreground"
        stroke={1.75}
      />
      <Input
        {...rest}
        className="h-9 rounded-full pr-8 pl-9 text-[13px] md:h-9 md:text-[13px] [&::-webkit-search-cancel-button]:hidden"
        onChange={(event) => onValueChange(event.target.value)}
        ref={input}
        type="search"
        value={value}
      />
      {value ? (
        <button
          aria-label={clearLabel}
          className="absolute right-1.5 z-10 inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
          onClick={() => {
            onValueChange("");
            input.current?.focus();
          }}
          type="button"
        >
          <IconX className="size-3.5" stroke={2} />
        </button>
      ) : null}
    </div>
  );
}
