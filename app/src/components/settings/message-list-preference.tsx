import { IconLayoutSidebar } from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { SegmentedTabs, ShimmerBar } from "@/components/liquid";
import { InlineNotice } from "@/components/states";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  saveUserPreferencesMutationOptions,
  useUserPreferences,
} from "@/lib/settings/message-list";

const EMPHASIS = [
  { value: "thread", label: "Title" },
  { value: "agent", label: "Bot name" },
] as const;

/**
 * Which line of a conversation stands out in the sidebar, as rows for General's Appearance card:
 * the choice, then a sample row drawn the way the sidebar will draw it.
 */
export function MessageListPreference() {
  const preferences = useUserPreferences();
  const queryClient = useQueryClient();
  const save = useMutation(
    saveUserPreferencesMutationOptions(queryClient, preferences.userId),
  );
  const emphasis =
    (save.isPending ? save.variables?.messageListEmphasis : undefined) ??
    preferences.data?.messageListEmphasis;

  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconLayoutSidebar />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Conversation list</ItemTitle>
          <ItemDescription>
            Choose which line stands out in the sidebar.
          </ItemDescription>
        </ItemContent>
        {/* On a phone the control takes its own line, so the words beside it are never squeezed. */}
        <ItemActions className="max-sm:basis-full max-sm:pl-11">
          {emphasis ? (
            <SegmentedTabs
              aria-label="Conversation list emphasis"
              onValueChange={(value) => {
                if (value !== emphasis && !save.isPending) {
                  save.mutate({ messageListEmphasis: value });
                }
              }}
              options={EMPHASIS}
              value={emphasis}
            />
          ) : preferences.isError ? null : (
            <ShimmerBar className="h-8 w-44 rounded-full" />
          )}
        </ItemActions>
      </Item>
      {preferences.isError ? (
        <InlineNotice
          className="mx-2 mb-2"
          onRetry={() => void preferences.refetch()}
          retrying={preferences.isRefetching}
        >
          Couldn't load this setting.
        </InlineNotice>
      ) : null}
      {save.isError ? (
        <InlineNotice className="mx-2 mb-2">{save.error.message}</InlineNotice>
      ) : null}
      {emphasis ? (
        <div className="flex gap-3 px-3 pb-3">
          {/* Stands where a row's icon would, so the sample lines up with the words above it. */}
          <span aria-hidden="true" className="w-8 shrink-0 max-sm:hidden" />
          {/* A sample row as the sidebar draws it, on the sidebar's own tint. */}
          <figure
            aria-label="Conversation list preview"
            className="flex h-14 w-full items-center rounded-row bg-inset px-3 sm:max-w-xs"
          >
            <ChannelItemContent
              participantIds={["message-list-preview"]}
              name="General Assistant"
              preview="Here's the plan for next week."
              lastMessageAt="2h"
              emphasis={emphasis}
            />
          </figure>
        </div>
      ) : null}
    </>
  );
}
