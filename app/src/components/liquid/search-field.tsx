import { IconSearch, IconX } from "@tabler/icons-react";
import { type ComponentProps, useRef } from "react";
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
      <input
        {...rest}
        className="liquid-field h-9 w-full min-w-0 rounded-full pr-8 pl-9 text-[13px] text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 max-md:h-11 max-md:text-base [&::-webkit-search-cancel-button]:hidden"
        data-slot="input"
        onChange={(event) => onValueChange(event.target.value)}
        ref={input}
        type="search"
        value={value}
      />
      {value ? (
        <button
          aria-label={clearLabel}
          className="absolute right-1.5 z-10 inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) max-md:after:absolute max-md:after:-inset-2.5 max-md:after:content-['']"
          onClick={() => {
            onValueChange("");
            input.current?.focus();
          }}
          type="button"
        >
          <IconX aria-hidden="true" className="size-3.5" stroke={2} />
        </button>
      ) : null}
    </div>
  );
}
