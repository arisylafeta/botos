import type { ActionCard } from "@openbot/shared/action-card";
import { useMemo } from "react";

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
  onSubmit?: (answers: Record<string, string>) => void;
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

export function QuestionsCardBody({ card }: QuestionsCardBodyProps) {
  const items = useMemo(() => deriveQuestionsFromCard(card), [card]);

  return (
    <div
      className="rounded-[8px] border border-[var(--glass-hairline)] bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] px-3 py-2.5"
      data-slot="questions-card-body"
    >
      <ol className="flex flex-col">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          const hasOptions = Boolean(item.options && item.options.length > 0);

          return (
            <li className="group flex gap-2.5" key={item.id}>
              <div
                aria-hidden="true"
                className="flex w-2 shrink-0 flex-col items-center"
              >
                <span className="mt-[5px] size-1.5 shrink-0 rounded-full bg-muted-foreground/45" />
                {!isLast ? (
                  <span className="mt-1 w-px flex-1 bg-foreground/12" />
                ) : null}
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-1 pb-2.5 group-last:pb-0">
                <span className="min-w-0 text-[12px] font-medium leading-[1.35] text-foreground">
                  {item.prompt}
                </span>

                {hasOptions ? (
                  <div className="flex flex-wrap gap-1">
                    {item.options?.map((option) => (
                      <span
                        className="inline-flex items-center rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[11px] leading-[1.3] text-muted-foreground"
                        key={option}
                      >
                        {option}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
