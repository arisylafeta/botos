import {
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { type SegmentedTabOption, SegmentedTabs } from "@/components/liquid";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

/**
 * A form's answer among two or three, on show side by side: New routine's It should and Starts.
 *
 * `SegmentedTabs` (CSS glass, the travelling lens every view switch uses), at its 40px size, with
 * what a form field needs on top and that control does not take: it says when its answer breaks a
 * rule, it locks, and it stacks on a phone, where three long answers do not fit side by side.
 *
 * Both are a `radiogroup` named by `aria-label`. `SegmentedTabs` forwards nothing else, so the
 * field's `id`, `aria-invalid` and `aria-describedby` are written onto its group here.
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
  options: readonly SegmentedTabOption<T>[];
  /** One answer per line under 768px, for answers too long to sit side by side there. */
  stackOnPhone?: boolean;
  value: T;
}) {
  const phone = useIsMobile();
  const stacked = stackOnPhone && phone;
  const wrapper = useRef<HTMLDivElement>(null);

  // The row is `SegmentedTabs`' own element: its field attributes are written after each draw.
  useEffect(() => {
    if (stacked) return;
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
          "ring-2 ring-destructive/40 ring-offset-0 " +
            (stacked ? "rounded-card" : "rounded-full"),
        disabled && "pointer-events-none opacity-50",
        className,
      )}
      data-slot="choice-tabs"
      inert={disabled}
      ref={wrapper}
    >
      {stacked ? (
        <StackedChoices
          aria-label={ariaLabel}
          describedBy={describedBy}
          disabled={disabled}
          id={id}
          invalid={invalid}
          onValueChange={onValueChange}
          options={options}
          value={value}
        />
      ) : (
        <SegmentedTabs<T>
          aria-label={ariaLabel}
          onValueChange={onValueChange}
          options={options}
          value={value}
        />
      )}
    </div>
  );
}

/**
 * The phone's answers, one per line in the same track, with the same lens travelling down to the
 * one chosen. The roles and keys of `SegmentedTabs`: a radio group, arrows move the choice.
 */
function StackedChoices<T extends string>({
  "aria-label": ariaLabel,
  describedBy,
  disabled,
  id,
  invalid,
  onValueChange,
  options,
  value,
}: {
  "aria-label": string;
  describedBy?: string;
  disabled: boolean;
  id?: string;
  invalid: boolean;
  onValueChange: (value: T) => void;
  options: readonly SegmentedTabOption<T>[];
  value: T;
}) {
  const group = useRef<HTMLDivElement>(null);
  const [lens, setLens] = useState<{ top: number; height: number } | null>(
    null,
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: options and value move the lens.
  useLayoutEffect(() => {
    const element = group.current;
    if (!element) return;
    const measure = () => {
      const chosen = element.querySelector<HTMLElement>(
        '[aria-checked="true"]',
      );
      setLens(
        chosen ? { top: chosen.offsetTop, height: chosen.offsetHeight } : null,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [options, value]);

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    event.preventDefault();
    const at = options.findIndex((option) => option.value === value);
    const next = options[(at + step + options.length) % options.length];
    if (!next) return;
    onValueChange(next.value);
    group.current
      ?.querySelector<HTMLElement>(`[data-value="${CSS.escape(next.value)}"]`)
      ?.focus();
  };

  return (
    <div
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      aria-invalid={invalid || undefined}
      aria-label={ariaLabel}
      aria-orientation="vertical"
      className="liquid-track relative isolate flex w-full flex-col rounded-card p-0.5"
      data-slot="segmented-tabs"
      id={id}
      onKeyDown={move}
      ref={group}
      role="radiogroup"
    >
      {lens ? (
        <span
          aria-hidden="true"
          className="liquid-tabs-lens absolute inset-x-0.5 top-0 -z-10 rounded-lg"
          style={{ height: lens.height, translate: `0 ${lens.top}px` }}
        />
      ) : null}
      {options.map((option) => {
        const chosen = option.value === value;
        return (
          // biome-ignore lint/a11y/useSemanticElements: a radio drawn as a button, as SegmentedTabs draws it.
          <button
            aria-checked={chosen}
            aria-label={option["aria-label"]}
            className={cn(
              "inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg px-4 font-medium text-sm outline-none transition-[color,scale] duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring) active:scale-[0.98] motion-reduce:scale-100!",
              chosen
                ? "text-primary-foreground"
                : "text-[color-mix(in_oklab,var(--muted-foreground)_82%,var(--foreground))] hover:text-foreground",
            )}
            data-value={option.value}
            key={option.value}
            onClick={() => onValueChange(option.value)}
            role="radio"
            tabIndex={chosen ? 0 : -1}
            type="button"
          >
            {option.icon}
            <span className="truncate">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
