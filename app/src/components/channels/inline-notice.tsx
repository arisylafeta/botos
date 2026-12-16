import type { ReactNode } from "react";
import { Notice } from "@/components/liquid";

/**
 * Something failed to load, said in one sentence with a way to try again.
 *
 * The shared liquid `Notice` (docs/liquid-ui/PLAN.md §1.10) in the words the conversation screens
 * use: always an error, and the way back is "Try again". Kept as its own name so the screens say
 * what they mean and the wording lives in one place.
 */
export function InlineNotice({
  children,
  onRetry,
  retrying = false,
  className,
  action,
}: {
  children: ReactNode;
  /** Re-runs what failed. Omit when there is nothing to re-run from here. */
  onRetry?: () => void;
  retrying?: boolean;
  className?: string;
  /** In place of Retry, when the way forward is something else. */
  action?: ReactNode;
}) {
  return (
    <Notice
      action={action}
      className={className}
      onRetry={onRetry}
      retrying={retrying}
      retryLabel="Try again"
      tone="error"
    >
      {children}
    </Notice>
  );
}
