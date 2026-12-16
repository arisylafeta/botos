import { IconPinFilled } from "@tabler/icons-react";
import { ChannelAvatar } from "@/components/channels/avatar";
import type { MessageListEmphasis } from "@/lib/settings/message-list";

/** Shared by live conversations and the appearance preference previews. */
export function ChannelItemContent({
  participantIds,
  name,
  title,
  displayedTitle = title,
  lastMessageAt,
  emphasis,
  busy = false,
  unread = false,
  pinned = false,
  revealing = false,
}: {
  participantIds: string[];
  name: string;
  title: string;
  displayedTitle?: string;
  lastMessageAt?: string;
  emphasis: MessageListEmphasis;
  busy?: boolean;
  unread?: boolean;
  pinned?: boolean;
  revealing?: boolean;
}) {
  const primaryText = `text-sm leading-5 tracking-[-1%] ${unread ? "font-semibold" : "font-medium"}`;
  const secondaryText = "text-xs leading-4 text-muted-foreground";

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      {/* One 32px slot for every row, with a fine ring so an orb reads as an object on the glass. */}
      <div
        className={
          participantIds.length === 1
            ? "flex size-8 shrink-0 items-center justify-center rounded-full shadow-[0_0_0_1px_var(--glass-hairline),0_1px_3px_rgb(0_0_0/0.12)]"
            : "flex size-8 shrink-0 items-center justify-center"
        }
      >
        <ChannelAvatar
          participantIds={participantIds}
          size={32}
          typing={busy}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span
            className={`min-w-0 flex-1 truncate ${emphasis === "agent" ? primaryText : secondaryText}`}
            title={name}
          >
            {name}
          </span>
          {/*
           * While a Bot works on it, the row says so where its time goes, in the one colour that means a Bot is acting
           * right now: said as well as shown by the orb, and the time is news only once the work is done.
           */}
          {busy ? (
            <span className="shrink-0 whitespace-nowrap font-medium text-[color-mix(in_oklch,var(--ring)_78%,var(--foreground))] text-xs leading-4">
              Working
            </span>
          ) : (
            <span className="shrink-0 whitespace-nowrap text-muted-foreground text-xs leading-4 tabular-nums">
              {lastMessageAt}
            </span>
          )}
          {unread ? (
            <span className="size-2 shrink-0 rounded-full bg-ring" />
          ) : null}
          {pinned ? (
            <IconPinFilled className="size-3 shrink-0 text-muted-foreground" />
          ) : null}
        </div>
        <div
          className={`mt-px truncate ${emphasis === "thread" ? primaryText : secondaryText}`}
          title={title}
        >
          {displayedTitle}
          {revealing ? (
            <span className="ml-0.5 inline-block h-3 w-px translate-y-px bg-foreground/70 align-middle" />
          ) : null}
        </div>
      </div>
    </div>
  );
}
