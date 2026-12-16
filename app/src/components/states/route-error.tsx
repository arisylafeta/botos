import { IconAlertTriangle } from "@tabler/icons-react";
import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { GlassButton } from "@/components/liquid-glass";
import { Button } from "@/components/ui/button";
import { ClientError } from "@/lib/client";
import { Forbidden } from "./forbidden";
import { NotFound } from "./not-found";
import { isOfflineError, Offline } from "./offline";
import { type StateLayout, StatePage } from "./state-page";
import { useThemeKey } from "./use-theme-key";

/**
 * What a route draws when its loader or its render threw: the router's `defaultErrorComponent`,
 * and the `errorComponent` of a layout that wants the failure kept inside its own panel.
 *
 * One boundary, four faces, chosen by what failed:
 * - the network (offline, or no answer at all) is `Offline`;
 * - a 401 or 403 from the server is `Forbidden`, with the server's own sentence;
 * - a 404 is `NotFound`;
 * - anything else says the page could not load, offers Try again and a way back, and keeps the
 *   error's message as a small line for whoever is asked to help.
 *
 * Try again re-runs the loaders (`router.invalidate`) and then resets the boundary, so a failure
 * that has passed clears without a reload.
 */
export function RouteError({
  error,
  layout,
  reset,
}: ErrorComponentProps & { layout?: StateLayout }) {
  const router = useRouter();
  const theme = useThemeKey();
  const retry = async () => {
    await router.invalidate();
    reset();
  };

  if (isOfflineError(error)) {
    return <Offline layout={layout} onRetry={retry} />;
  }
  if (error instanceof ClientError) {
    if (error.status === 401 || error.status === 403) {
      return <Forbidden layout={layout}>{error.message}</Forbidden>;
    }
    if (error.status === 404) return <NotFound layout={layout} />;
  }

  const message = error instanceof Error ? error.message.trim() : "";
  return (
    <StatePage
      actions={
        <>
          <GlassButton
            className="bg-primary text-primary-foreground"
            key={theme}
            material="tinted"
            onClick={() => void retry()}
          >
            Try again
          </GlassButton>
          <Button
            className="h-10 px-4"
            onClick={() => router.history.back()}
            variant="ghost"
          >
            Go back
          </Button>
        </>
      }
      // A sentence the server wrote for a person is worth showing; a stack of internals is not.
      detail={message && message.length <= 160 ? message : undefined}
      icon={IconAlertTriangle}
      layout={layout}
      title="This page couldn't load"
      tone="danger"
    >
      Something went wrong on the way. Try again, or go back to where you were.
    </StatePage>
  );
}
