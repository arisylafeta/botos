import { IconHandStop } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ASK_FIRST_DESCRIPTION,
  ASK_FIRST_TITLE,
} from "@/components/approvals/ask-first-copy";
import { GlassSwitch } from "@/components/settings/glass-switch";
import { InlineNotice } from "@/components/states";
import {
  approvalInboxOptions,
  approvalPreferencesMutationOptions,
} from "@/lib/approvals";
import { queryClient } from "@/query-client";

/**
 * The approval step's one setting, offered on the step rather than described: Extra vigilant, the
 * same switch and the same preference as Settings → Approvals, in the same words
 * (ask-first-copy.ts). It takes effect when switched, and a change that fails is said under it.
 *
 * The step is still a picture of what a Bot asks; the switch sits with the words, outside the
 * picture's frame, because it is the one real control here.
 */
export function AskFirstSwitch() {
  // Read once: the inbox's own polling is for the approvals page, not for a single switch.
  const inbox = useQuery({ ...approvalInboxOptions(), refetchInterval: false });
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  // While a change is on its way, the switch shows it rather than snapping back until it lands.
  const checked = preferences.isPending
    ? preferences.variables.enabled === true
    : (inbox.data?.enabled ?? false);
  return (
    <div className="flex w-full flex-col gap-2 text-left">
      {/* One card, one row: what the switch is, what it adds, and the switch. */}
      <div
        className="liquid-card flex items-center gap-3 rounded-card border p-3"
        data-slot="item"
      >
        <span
          aria-hidden
          className="liquid-inset grid size-8 shrink-0 place-items-center self-start rounded-[8px] text-muted-foreground"
        >
          <IconHandStop className="size-4" stroke={1.75} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-sm font-medium">{ASK_FIRST_TITLE}</p>
          <p className="text-sm leading-snug text-pretty text-muted-foreground sm:text-xs sm:leading-normal">
            {ASK_FIRST_DESCRIPTION}
          </p>
        </div>
        <GlassSwitch
          aria-label={ASK_FIRST_TITLE}
          checked={checked}
          className="mx-1"
          disabled={inbox.isPending || preferences.isPending}
          onCheckedChange={(enabled) => preferences.mutate({ enabled })}
        />
      </div>
      {preferences.error ? (
        <InlineNotice>
          Couldn't change it. Try again, or change it later in Settings.
        </InlineNotice>
      ) : inbox.error ? (
        <InlineNotice tone="info">
          Couldn't load this setting. You can change it later in Settings.
        </InlineNotice>
      ) : null}
    </div>
  );
}
