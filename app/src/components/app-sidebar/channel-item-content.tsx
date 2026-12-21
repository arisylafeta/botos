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
  const primaryText = `text-[12px] leading-[16px] tracking-[-0.005em] text-foreground/90 ${unread ? "font-medium" : "font-normal"}`;
  const secondaryText =
    "text-[10.5px] leading-[14px] font-normal text-muted-foreground/75";

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      {/* Compact 28px slot matching Grok Bot sidebar density so free-floating avatars stay crisp. */}
      <div className="flex size-7 shrink-0 items-center justify-center">
        <ChannelAvatar
          participantIds={participantIds}
          size={28}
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
            <span className="shrink-0 whitespace-nowrap font-medium text-[10.5px] text-[color-mix(in_oklch,var(--ring)_78%,var(--foreground))] leading-[14px]">
              Working
            </span>
          ) : (
            <span className="shrink-0 whitespace-nowrap text-[10.5px] text-muted-foreground/55 leading-[14px] tabular-nums">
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
          className={`truncate ${emphasis === "thread" ? primaryText : secondaryText}`}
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
