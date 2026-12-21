import { IconWifiOff } from "@tabler/icons-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { PrimaryButton } from "@/components/liquid";
import { type StateLayout, StatePage } from "./state-page";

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

/** The page could not be reached: no network, or BotOS did not answer. */
export function Offline({
  layout,
  onRetry,
}: {
  layout?: StateLayout;
  /** Tries the page again. Its promise is what the button shows. */
  onRetry: () => Promise<unknown> | unknown;
}) {
  const online = useOnline();
  // What the button says: "Try again", "Trying…" while the page is asked again, and "Connected"
  // for a moment once it answered.
  const [attempt, setAttempt] = useState<"idle" | "trying" | "connected">(
    "idle",
  );
  useEffect(() => {
    if (attempt !== "connected") return;
    const timer = setTimeout(() => setAttempt("idle"), 1200);
    return () => clearTimeout(timer);
  }, [attempt]);
  async function retry() {
    setAttempt("trying");
    try {
      await onRetry();
      setAttempt("connected");
    } catch {
      setAttempt("idle");
    }
  }
  return (
    <StatePage
      actions={
        <PrimaryButton
          aria-busy={attempt === "trying" ? true : undefined}
          disabled={attempt === "trying"}
          onClick={() => void retry()}
        >
          {attempt === "trying"
            ? "Trying…"
            : attempt === "connected"
              ? "Connected"
              : "Try again"}
        </PrimaryButton>
      }
      icon={IconWifiOff}
      layout={layout}
      title={online ? "Couldn't reach Supabots" : "You're offline"}
      tone="warning"
    >
      {online
        ? "Supabots didn't answer. Check your connection, then try again."
        : "Check your connection. This page loads again once you're back online."}
    </StatePage>
  );
}
