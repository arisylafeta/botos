import { IconRadar } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  FieldError,
  InlineNotice,
} from "@/components/connections/liquid-parts";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { proactiveAllowedQueryOptions } from "@/lib/proactive";
import {
  saveUserPreferencesMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";
import { queryClient } from "@/query-client";

/**
 * The person's own switch for every one of their Bots' check-ins at once, under the Routines list.
 * Off stops every Bot's background checks for them before any model call; each Bot's own check-in
 * is kept, so turning this back on restores them as they were.
 *
 * The same read and write as `settings/check-ins.tsx`, drawn for this page: a section with a
 * heading, so the card does not float under the list, and a switch that says its state in a word
 * beside it. When an admin turned check-ins off the switch is off, cannot be changed, and says who
 * turned it off; the person's own choice is kept underneath.
 */
export function CheckInsSwitchSection() {
  const preferences = useUserPreferences();
  const allowed = useQuery(proactiveAllowedQueryOptions());
  const save = useMutation(
    saveUserPreferencesMutationOptions(queryClient, preferences.userId),
  );
  // The switch follows the press while the save is out, and the stored answer after.
  const chosen =
    (save.isPending ? save.variables?.proactive : undefined) ??
    preferences.data?.proactive;
  const byAdmin = allowed.data === false;
  const on = chosen === "on" && !byAdmin;
  return (
    <PageSection
      description="A check-in only reads and tells you. One switch stops or starts them for every Bot."
      title="Check-ins"
    >
      {preferences.isPending ? (
        <LoadingRows label="Loading your check-ins" rows={1} />
      ) : preferences.error ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => preferences.refetch()}
          retrying={preferences.isFetching}
        >
          Couldn't load your check-ins. Try again in a moment.
        </InlineNotice>
      ) : (
        <PageRows className="liquid-fade-in">
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconRadar />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>Check-ins from all your Bots</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {byAdmin
                  ? "Turned off by your admin."
                  : on
                    ? "Your Bots check what they can read and tell you when something needs you, at most once an hour."
                    : "None of your Bots check in for you."}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="gap-2.5">
              {/* The state in a word, so the switch is not read by its colour alone. */}
              <span
                aria-hidden="true"
                className="w-6 text-right text-muted-foreground text-sm tabular-nums"
              >
                {on ? "On" : "Off"}
              </span>
              <Switch
                aria-label="Check-ins for all your Bots"
                checked={on}
                disabled={byAdmin || save.isPending}
                onCheckedChange={(next) =>
                  save.mutate({ proactive: next ? "on" : "off" })
                }
              />
            </ItemActions>
          </Item>
        </PageRows>
      )}
      {save.error ? (
        <FieldError className="mt-3">{save.error.message}</FieldError>
      ) : null}
    </PageSection>
  );
}
