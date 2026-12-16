import { WEB_HARNESSES } from "@openbot/shared/harnesses";
import { IconChevronRight } from "@tabler/icons-react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { LIQUID_FOCUS, LIQUID_INSET } from "@/components/bots/liquid";
import { cn } from "@/lib/utils";

/** Every framework the New Bot sheet can connect that has a mark to draw, in the sheet's order. */
const MARKED = WEB_HARNESSES.filter((harness) => harness.mark);

/** The three named in the sentence: the ones people look for first, by id so a rename follows. */
const NAMED = ["claude-agent-sdk", "langgraph", "google-adk"]
  .map((id) => MARKED.find((harness) => harness.id === id)?.name)
  .filter((name): name is string => Boolean(name));

/** Two rows, so all of them fit at the width the sheet gives the card. */
const ROWS = [
  MARKED.slice(0, Math.ceil(MARKED.length / 2)),
  MARKED.slice(Math.ceil(MARKED.length / 2)),
];

/**
 * The way into connecting an agent somebody already built, at the bottom of the New Bot sheet's
 * first step. An inset tile with every supported framework's mark, so the support is seen before
 * anybody goes looking for it. The whole card is the button.
 */
export function CustomAgentCta({
  disabled,
  onConnect,
}: {
  disabled?: boolean;
  onConnect: () => void;
}) {
  const others = MARKED.length - NAMED.length;
  return (
    <button
      className={cn(
        LIQUID_INSET,
        LIQUID_FOCUS,
        "flex w-full items-center gap-4 rounded-[14px] p-4 text-left sm:gap-5 sm:px-5",
        "transition-[background-color,transform] duration-150 ease-out motion-reduce:transition-none",
        "hover:bg-foreground/[0.06] active:scale-[0.99] active:bg-foreground/[0.08] motion-reduce:active:scale-100",
        "dark:hover:bg-foreground/[0.08] dark:active:bg-foreground/[0.1]",
        "disabled:pointer-events-none disabled:opacity-50",
      )}
      disabled={disabled}
      onClick={onConnect}
      type="button"
    >
      {/* Hidden on a phone, where the sentence needs the width. */}
      <span aria-hidden="true" className="hidden shrink-0 flex-col sm:flex">
        {ROWS.map((row, index) => (
          <span
            className={cn("flex -space-x-2", index > 0 && "-mt-1.5 ml-4")}
            key={row[0]?.id ?? index}
          >
            {row.map((harness) => (
              /*
               * White in dark as well as light: the marks are drawn for a white ground (see
               * HarnessMark), and one disc is quieter than a white tile inside a dark disc.
               */
              <span
                className="grid size-9 place-items-center rounded-full bg-background shadow-[0_0_0_1px_color-mix(in_oklch,var(--foreground)_10%,transparent)] dark:bg-white dark:shadow-[0_0_0_1.5px_var(--popover)]"
                key={harness.id}
              >
                <HarnessMark
                  className="size-[18px] rounded-none dark:bg-transparent dark:p-0"
                  id={harness.mark}
                  name={harness.name}
                />
              </span>
            ))}
          </span>
        ))}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-base tracking-[-0.01em]">
          Bring your own agent
        </span>
        <span className="mt-0.5 block text-pretty text-muted-foreground text-sm">
          Connect an agent built with {NAMED.join(", ")} or {others} other
          frameworks.
        </span>
      </span>
      <IconChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
        stroke={1.75}
      />
    </button>
  );
}
