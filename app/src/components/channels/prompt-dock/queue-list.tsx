import { IconClock, IconCornerDownRight, IconX } from "@tabler/icons-react";
import type { ChatFile } from "@/lib/chat/use-channel-chat";
import { cn } from "@/lib/utils";

export interface QueuedMessageItem {
  id: string;
  text: string;
  files?: readonly ChatFile[];
  mode: "queued" | "steered";
}

export interface QueueListProps {
  items: readonly QueuedMessageItem[];
  busy?: boolean;
  onSteer?: (id: string) => void | Promise<void>;
  onRemove?: (id: string) => void;
}

/**
 * Slim 1-line rows in `PromptDock` showing waiting/steered messages with 1-click Steer and remove.
 */
export function QueueList({
  items,
  busy = false,
  onSteer,
  onRemove,
}: QueueListProps) {
  if (!items.length) return null;

  return (
    <section aria-label="Queued messages" className="px-3 py-1">
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {items.map((item) => {
          const isSteered = item.mode === "steered";
          const preview =
            item.text.trim() ||
            (item.files?.length
              ? `${item.files.length} ${item.files.length === 1 ? "attachment" : "attachments"}`
              : "Queued message");

          return (
            <li
              className="flex min-h-7 items-center gap-2 text-[12px] max-md:min-h-9"
              key={item.id}
            >
              <span
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                  isSteered
                    ? "bg-primary/10 text-primary"
                    : "bg-muted/70 text-muted-foreground",
                )}
              >
                {isSteered ? (
                  <>
                    <IconCornerDownRight
                      aria-hidden="true"
                      className="size-3 shrink-0"
                      stroke={2}
                    />
                    <span>Steer · after this step</span>
                  </>
                ) : (
                  <>
                    <IconClock
                      aria-hidden="true"
                      className="size-3 shrink-0"
                      stroke={2}
                    />
                    <span>Queued · next</span>
                  </>
                )}
              </span>

              <span className="min-w-0 flex-1 truncate text-foreground">
                {preview}
              </span>

              {!isSteered && busy && onSteer && item.text.trim() ? (
                <button
                  className="shrink-0 rounded-full border border-border/70 bg-background/60 px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-surface-hover"
                  onClick={() => void onSteer(item.id)}
                  type="button"
                >
                  Steer
                </button>
              ) : null}

              {onRemove ? (
                <button
                  aria-label="Remove queued message"
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
                  onClick={() => onRemove(item.id)}
                  type="button"
                >
                  <IconX aria-hidden="true" className="size-3" stroke={2} />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
