import type { Message } from "@openbot/shared/ag-ui-types";
import type { ReactNode } from "react";
import { ConversationView } from "@/components/channels/conversation-view";
import { cn } from "@/lib/utils";

export interface TranscriptSkeletonProps {
  /** So the composer's `+` holds its place from the first frame (disabled until the chat mounts). */
  channelId?: string;
  /** The model pill's reserved room, as the loaded chat will draw it (e.g. `<ModelPicker loading />`). */
  modelPicker?: ReactNode;
  className?: string;
}

const NO_MESSAGES: readonly Message[] = [];
const ignoreSubmit = () => undefined;

/**
 * A conversation while its read is on the way: the real `ConversationView`, full height, restoring
 * its transcript (`RestoringTranscript`: the one `role="status"`) with its composer docked and
 * disabled at the bottom. The chat takes over in exactly the same geometry, so the composer never
 * jumps up the pane when messages land. Disabled rather than open: words typed into a box that is
 * about to unmount would be lost.
 */
export function TranscriptSkeleton({
  channelId,
  modelPicker,
  className,
}: TranscriptSkeletonProps) {
  return (
    <div
      className={cn(
        "relative isolate flex min-h-0 min-w-0 flex-1 flex-col",
        className,
      )}
      data-slot="transcript-skeleton"
    >
      <ConversationView
        {...(channelId ? { channelId } : {})}
        disabled
        messages={NO_MESSAGES}
        modelPicker={modelPicker}
        onSubmit={ignoreSubmit}
        restoring
      />
    </div>
  );
}
