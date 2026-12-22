import { IconPinFilled } from "@tabler/icons-react";
import { ChannelAvatar } from "@/components/channels/avatar";
import type { MessageListEmphasis } from "@/lib/settings/message-list";
import { cn } from "@/lib/utils";

/**
 * One roster row's content, as a messaging app draws it: who on the first line with when on its
 * right, what was last said on the second. Shared by Bot rows, group rows and the appearance
 * preference preview.
 *
 * The second line is never the conversation's title: each Bot has one conversation, so its name
 * already says which one it is, and the last message is what changed.
 */
export function ChannelItemContent({
  participantIds,
  name,
  preview,
  lastMessageAt,
  emphasis: _emphasis,
  busy = false,
  unread = false,
  pinned = false,
}: {
  participantIds: string[];
  /** The Bot's name, or the group's. */
  name: string;
  /** The last message as one line, or null for a conversation nobody has used yet. */
  preview?: string | null;
  /** Already relative ("2h"). Absent for a Bot with no conversation yet. */
  lastMessageAt?: string;
  emphasis: MessageListEmphasis;
  busy?: boolean;
  unread?: boolean;
  pinned?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      {/* Crisp 32px slot for free-floating avatars; toppers may rise above it. */}
      <div className="flex size-8 shrink-0 items-center justify-center overflow-visible">
        <ChannelAvatar
          participantIds={participantIds}
          size={32}
          typing={busy}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-1.5">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[13px] text-foreground leading-[18px] tracking-[-0.01em]",
              unread ? "font-semibold" : "font-medium",
            )}
            title={name}
          >
            {name}
          </span>
          {pinned ? (
            <IconPinFilled
              aria-label="Pinned"
              className="size-3 shrink-0 self-center text-muted-foreground/70"
            />
          ) : null}
          {busy ? (
            <span className="shrink-0 whitespace-nowrap font-medium text-[11px] text-[color-mix(in_oklch,var(--ring)_78%,var(--foreground))] leading-[18px]">
              Working
            </span>
          ) : lastMessageAt ? (
            <span
              className={cn(
                "shrink-0 whitespace-nowrap text-[11px] tabular-nums leading-[18px]",
                unread ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {lastMessageAt}
            </span>
          ) : null}
        </div>
        <div className="mt-px flex items-center gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[12px] leading-4",
              preview
                ? unread
                  ? "text-foreground/80"
                  : "text-muted-foreground"
                : "text-muted-foreground/60",
            )}
            title={preview ?? undefined}
          >
            {preview || "No messages yet"}
          </span>
          {unread ? (
            <span
              aria-label="Unread"
              className="size-2 shrink-0 rounded-full bg-ring"
              role="img"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
