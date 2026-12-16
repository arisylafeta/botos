import { IconWifiOff } from "@tabler/icons-react";
import { useSyncExternalStore } from "react";
import { GlassActionButton } from "@/components/liquid-glass";
import { type StateLayout, StatePage } from "./state-page";
import { useThemeKey } from "./use-theme-key";

function subscribe(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** Whether the browser has a network at all. True on the server and wherever it cannot say. */
export function useOnline(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
}

/**
 * A failure that looks like the network rather than the server: the browser says it is offline, or
 * the request never got an answer (`fetch` rejects with a `TypeError` then).
 */
export function isOfflineError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  return (
    error instanceof TypeError && /fetch|network|load/i.test(error.message)
  );
}

/** The page could not be reached: no network, or OpenBot did not answer. */
export function Offline({
  layout,
  onRetry,
}: {
  layout?: StateLayout;
  /** Tries the page again. Its promise is what the button shows. */
  onRetry: () => Promise<unknown> | unknown;
}) {
  const theme = useThemeKey();
  const online = useOnline();
  return (
    <StatePage
      actions={
        <GlassActionButton
          className="bg-primary text-primary-foreground"
          key={theme}
          material="tinted"
          onAction={async () => {
            await onRetry();
          }}
          pendingLabel="Trying"
          resetAfter={1200}
          successLabel="Connected"
        >
          Try again
        </GlassActionButton>
      }
      icon={IconWifiOff}
      layout={layout}
      title={online ? "Couldn't reach OpenBot" : "You're offline"}
      tone="warning"
    >
      {online
        ? "OpenBot didn't answer. Check your connection, then try again."
        : "Check your connection. This page loads again once you're back online."}
    </StatePage>
  );
}
