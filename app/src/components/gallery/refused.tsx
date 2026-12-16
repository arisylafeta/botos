import { IconAlertTriangle } from "@tabler/icons-react";

/**
 * Visible component refusal, using the same blocked-action semantics as computer policy refusals.
 */
export function RefusedCard({
  title,
  reason,
}: {
  /** The component's own title where we know it, so a person is not shown a tool name. */
  title: string;
  reason: string;
}) {
  return (
    <div
      data-slot="gallery-frame"
      className="liquid-card my-2 flex w-full max-w-2xl items-start gap-3 rounded-card px-4 py-3"
      data-testid="component-refused"
      role="status"
    >
      <IconAlertTriangle
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-destructive"
        stroke={1.75}
      />
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-medium">Not shown: {title}</p>
        <p className="mt-1 break-words text-sm text-muted-foreground">
          {reason}
        </p>
      </div>
    </div>
  );
}
