import type { ActionCard } from "@openbot/shared/action-card";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";

export interface DecisionCardBodyProps {
  card: ActionCard;
  resolving?: boolean;
  confirmLabel?: string;
  dismissLabel?: string;
  onResolve: (outcome: "approved" | "rejected", choiceId?: string) => void;
}

export function DecisionCardBody({
  card,
  resolving = false,
  confirmLabel = "Confirm",
  dismissLabel = "Dismiss",
  onResolve,
}: DecisionCardBodyProps) {
  const options = useMemo(
    () => (card.preview?.type === "choices" ? card.preview.options : []),
    [card.preview],
  );

  const [selectedChoiceId, setSelectedChoiceId] = useState<string | undefined>(
    options[0]?.id,
  );

  useEffect(() => {
    if (options.length === 0) {
      setSelectedChoiceId(undefined);
      return;
    }
    setSelectedChoiceId((prev) =>
      prev && options.some((opt) => opt.id === prev) ? prev : options[0]?.id,
    );
  }, [options]);

  return (
    <div className="flex flex-col gap-3" data-slot="decision-card-body">
      {options.length > 0 ? (
        <div
          aria-label={card.headline}
          className="flex flex-col gap-2"
          role="radiogroup"
        >
          {options.map((opt) => {
            const selected = selectedChoiceId === opt.id;
            return (
              // biome-ignore lint/a11y/useSemanticElements: custom radio card option inside radiogroup
              <button
                aria-checked={selected}
                className={cn(
                  "flex w-full cursor-pointer items-start gap-2 rounded-[8px] border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11",
                  selected
                    ? "border-primary bg-[color-mix(in_oklab,var(--primary)_10%,var(--card))] ring-1 ring-primary"
                    : "border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))]",
                )}
                disabled={resolving}
                key={opt.id}
                onClick={() => setSelectedChoiceId(opt.id)}
                role="radio"
                type="button"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border",
                    selected ? "border-primary" : "border-muted-foreground/45",
                  )}
                >
                  {selected ? (
                    <span className="size-2 rounded-full bg-primary" />
                  ) : null}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-[12.5px] font-medium text-foreground">
                    {opt.title}
                  </span>
                  {opt.meta ? (
                    <span className="line-clamp-2 text-[11.5px] leading-[1.35] text-muted-foreground">
                      {opt.meta}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <button
          className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-primary px-3.5 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
          disabled={resolving || (options.length > 0 && !selectedChoiceId)}
          onClick={() => onResolve("approved", selectedChoiceId)}
          type="button"
        >
          {confirmLabel}
        </button>
        <button
          className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full border-0 bg-foreground/[0.06] px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.1] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
          disabled={resolving}
          onClick={() => onResolve("rejected")}
          type="button"
        >
          {dismissLabel}
        </button>
      </div>
    </div>
  );
}
