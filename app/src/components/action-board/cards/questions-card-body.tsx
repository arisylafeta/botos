import type { ActionCard } from "@openbot/shared/action-card";
import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";

export interface ActionCardQuestion {
  id: string;
  label?: string;
  prompt: string;
  options?: string[];
  placeholder?: string;
}

export interface QuestionsCardBodyProps {
  card: ActionCard;
  resolving?: boolean;
  submitLabel?: string;
  dismissLabel?: string;
  onSubmit: (answers: Record<string, string>) => void;
  onDismiss?: () => void;
}

function deriveQuestionsFromCard(card: ActionCard): ActionCardQuestion[] {
  if (card.preview?.type === "questions" && card.preview.items.length > 0) {
    return card.preview.items.map((item) => ({
      id: item.id,
      prompt: item.prompt,
      options: item.options,
      placeholder: item.placeholder ?? "Type your answer…",
    }));
  }

  if (card.preview?.type === "steps" && card.preview.steps.length > 0) {
    return card.preview.steps.map((step, index) => ({
      id: `q-${index + 1}`,
      prompt: step.title,
      placeholder: step.meta || "Type your answer…",
    }));
  }

  if (card.rows.length > 0) {
    return card.rows.map((row, index) => {
      const chipOptions =
        row.details && row.details.length > 0
          ? row.details
              .map((detail) => detail.v)
              .filter(Boolean)
              .slice(0, 4)
          : undefined;
      return {
        id: `q-${index + 1}-${row.key}`,
        label: row.key,
        prompt: row.lead,
        options: chipOptions,
        placeholder: `Answer ${row.key}…`,
      };
    });
  }

  return [
    {
      id: "q-1",
      prompt: card.summary || card.headline,
      placeholder: "Type your answer…",
    },
  ];
}

export function QuestionsCardBody({
  card,
  resolving = false,
  submitLabel = "Submit",
  dismissLabel = "Dismiss",
  onSubmit,
  onDismiss,
}: QuestionsCardBodyProps) {
  const items = useMemo(() => deriveQuestionsFromCard(card), [card]);

  const [answers, setAnswers] = useState<Record<string, string>>({});

  const setAnswer = (id: string, value: string) => {
    setAnswers((prev) => ({ ...prev, [id]: value }));
  };

  const hasAnyAnswer = items.some((item) => Boolean(answers[item.id]?.trim()));

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (resolving || !hasAnyAnswer) return;

    const cleaned: Record<string, string> = {};

    for (const item of items) {
      const value = answers[item.id]?.trim();
      if (!value) continue;
      cleaned[item.id] = value;
    }

    if (Object.keys(cleaned).length === 0) return;
    onSubmit(cleaned);
  };

  return (
    <form
      className="flex flex-col gap-3"
      data-slot="questions-card-body"
      onSubmit={handleSubmit}
    >
      <div className="flex flex-col gap-2">
        {items.map((item, index) => {
          const currentValue = answers[item.id] ?? "";
          const hasChips = Boolean(item.options && item.options.length > 0);

          return (
            <div
              className="flex flex-col gap-2 rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] p-3"
              key={item.id}
            >
              <div className="flex items-baseline gap-2">
                {items.length > 1 ? (
                  <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                    {index + 1}/{items.length}
                  </span>
                ) : null}
                <span className="min-w-0 text-[12px] font-medium leading-[1.35] text-foreground">
                  {item.prompt}
                </span>
              </div>

              {hasChips ? (
                <div className="flex flex-wrap gap-1">
                  {item.options?.map((option) => {
                    const selected = currentValue === option;
                    return (
                      <button
                        aria-pressed={selected}
                        className={cn(
                          "inline-flex h-7 cursor-pointer items-center rounded-[8px] border px-2.5 text-[11.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11",
                          selected
                            ? "border-primary bg-[color-mix(in_oklab,var(--primary)_10%,var(--card))] text-foreground"
                            : "border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] text-muted-foreground hover:bg-[color-mix(in_oklab,var(--foreground)_8%,var(--card))] hover:text-foreground",
                        )}
                        disabled={resolving}
                        key={option}
                        onClick={() =>
                          setAnswer(item.id, selected ? "" : option)
                        }
                        type="button"
                      >
                        {option}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <input
                  aria-label={item.label ?? item.prompt}
                  className="liquid-field h-8 w-full rounded-[8px] px-2.5 text-[12px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:opacity-50 max-md:min-h-11 max-md:text-base"
                  disabled={resolving}
                  onChange={(event) => setAnswer(item.id, event.target.value)}
                  placeholder={item.placeholder ?? "Type your answer…"}
                  type="text"
                  value={currentValue}
                />
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2">
        <button
          className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-primary px-3.5 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
          disabled={resolving || !hasAnyAnswer}
          type="submit"
        >
          {submitLabel}
        </button>
        {onDismiss ? (
          <button
            className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-foreground/[0.06] px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.1] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] disabled:pointer-events-none disabled:opacity-50 max-md:min-h-11"
            disabled={resolving}
            onClick={onDismiss}
            type="button"
          >
            {dismissLabel}
          </button>
        ) : null}
      </div>
    </form>
  );
}
