import { IconX } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { openTeamFeatures } from "@/components/edition/team-features-dialog";
import { Button } from "@/components/ui/button";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  dismissSelfHostBannerMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";

/**
 * A small pill at the top of the panel offering help self-hosting OpenBot, until this person closes it.
 *
 * Hidden until both answers are in, so it never flashes on and then off: the deployment has to say
 * the banner is on (a fork running OpenBot for its own people turns it off), and this person's
 * preferences have to say they have not closed it.
 */
export function SelfHostBanner() {
  const queryClient = useQueryClient();
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const { data: preferences, userId } = useUserPreferences();
  const dismiss = useMutation(
    dismissSelfHostBannerMutationOptions(queryClient, userId),
  );

  if (!capabilities?.selfHostBanner) return null;
  if (!preferences || preferences.selfHostBannerDismissed) return null;

  return (
    <aside
      aria-label="Self-host OpenBot"
      className="liquid-card z-10 mx-3 mt-3 flex min-h-9 w-fit max-w-[calc(100%-1.5rem)] shrink-0 items-center gap-1 self-start rounded-full py-0.5 pr-1 pl-3.5 text-sm"
    >
      {/*
       * Packed from the left rather than pushing Dismiss to the far right: on localhost CopilotKit's
       * dev inspector floats over the top-right corner, which is where somebody trying OpenBot first
       * sees this, and a Dismiss under it cannot be clicked.
       *
       * One line on every screen: the sentence is cut short with an ellipsis before the pill would
       * wrap, the whole of it is the pill's title, and the link and Dismiss never shrink.
       */}
      <p
        className="min-w-0 truncate text-foreground"
        title="Self-host OpenBot for your organization."
      >
        Self-host OpenBot for your organization.
      </p>
      <span className="flex shrink-0 items-center gap-0.5 pl-1">
        {/* Opens the OpenBot for Business dialog, where the calendar is, in the app. */}
        <Button
          className="h-7 px-1.5 font-medium"
          onClick={openTeamFeatures}
          size="sm"
          variant="link"
        >
          Book a call
        </Button>
        <Button
          aria-label="Dismiss"
          className="size-7 text-muted-foreground hover:text-foreground"
          onClick={() => dismiss.mutate()}
          size="icon-sm"
          variant="ghost"
        >
          <IconX />
        </Button>
      </span>
    </aside>
  );
}
