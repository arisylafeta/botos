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
  emphasis: _emphasis,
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
  const primaryText = `text-[12.5px] leading-[17px] tracking-[-0.01em] text-foreground ${unread ? "font-semibold" : "font-medium"}`;
  const secondaryText =
    "text-[10.5px] leading-[14px] font-normal text-muted-foreground/75";

  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      {/* Crisp 32px slot for free-floating bloub avatars. */}
      <div className="flex size-8 shrink-0 items-center justify-center">
        <ChannelAvatar
          participantIds={participantIds}
          size={32}
          typing={busy}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span
            className={`min-w-0 flex-1 truncate ${primaryText}`}
            title={name}
          >
            {name}
          </span>
          {pinned ? (
            <IconPinFilled className="size-3 shrink-0 text-muted-foreground/70" />
          ) : null}
        </div>
        <div
          className={`mt-0.5 flex items-center gap-1 truncate ${secondaryText}`}
          title={title}
        >
          {busy || lastMessageAt ? (
            <>
              {busy ? (
                <span className="shrink-0 whitespace-nowrap font-medium text-[color-mix(in_oklch,var(--ring)_78%,var(--foreground))]">
                  Working
                </span>
              ) : (
                <span className="shrink-0 whitespace-nowrap tabular-nums">
                  {lastMessageAt}
                </span>
              )}
              {displayedTitle ? (
                <span aria-hidden="true" className="shrink-0 opacity-60">
                  ·
                </span>
              ) : null}
            </>
          ) : null}
          <span className="min-w-0 truncate">
            {displayedTitle}
            {revealing ? (
              <span className="ml-0.5 inline-block h-3 w-px translate-y-px bg-foreground/70 align-middle" />
            ) : null}
          </span>
        </div>
      </div>
      {unread ? (
        <span className="size-2 shrink-0 rounded-full bg-ring" />
      ) : null}
    </div>
  );
}
