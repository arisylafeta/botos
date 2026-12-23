import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { ShimmerBar } from "@/components/liquid";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import type { BotAvatarDesign } from "@/lib/settings/bot-avatars";

/**
 * Room for the orb's halo inside the transcript's scroller, which cuts whatever reaches past its
 * edge. The halo (the pattern and the orb's glow) reaches 40px past the orb, and the column gives it
 * only its 16px gutter until the pane is wide enough to centre the 768px column with 24px either
 * side (52rem, with room for a scrollbar). Below that the intro steps in by the 24px it lacks.
 * Reported on 1.0.1 at the desktop's default window: the halo was cut flat at the pane's edge.
 */
const HALO_ROOM = "@max-[52rem]:ps-6";

/**
 * The top of a conversation with one Bot: its orb, its name, what it does, and who can see it.
 *
 * Drawn from the Bot's profile, with visibility shown only in the team edition.
 * It is the first thing in the transcript's scroll content and scrolls away with it.
 *
 * The empty-state pattern sits behind the orb as a halo (`.orb-pattern` in styles.css), so it follows
 * the `--empty-pattern*` tokens and a skin that turns the pattern off turns this off too.
 */
export function ConversationIntro({
  agent,
}: {
  agent: {
    id: string;
    name: string;
    title?: string | null;
    roleDescription?: string | null;
    avatarSeed?: string | null;
    avatarDesign?: BotAvatarDesign | null;
    visibility: "public" | "private";
  };
}) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const about = [
    agent.title && shownSubtitle(agent.title),
    agent.roleDescription,
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" · ");
  return (
    <div className={`flex items-center gap-5 pt-4 pb-2 ${HALO_ROOM}`}>
      <div className="relative isolate grid shrink-0 place-items-center">
        <div aria-hidden className="orb-pattern" />
        <BotOrb
          avatarDesign={agent.avatarDesign}
          botId={agent.id}
          name={agent.name}
          seed={agent.avatarSeed || agent.id}
          size={96}
        />
      </div>
      <div className="min-w-0">
        <h1 className="font-semibold text-2xl leading-8 tracking-[-0.018em]">
          {agent.name}
        </h1>
        {/* Two lines at most: a role can run to a paragraph, and the intro introduces, it doesn't brief.
            The whole role is on the Bot's page and in the detail pane. */}
        {about ? (
          <p
            className="mt-1 line-clamp-2 max-w-[60ch] text-muted-foreground leading-6"
            title={about}
          >
            {about}
          </p>
        ) : null}
        {personal ? null : (
          <div className="mt-3 flex flex-wrap gap-2">
            <span className="liquid-inset inline-flex h-6 items-center rounded-full px-2.5 font-medium text-muted-foreground text-xs">
              {agent.visibility === "public" ? "Public" : "Private"}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Where the intro will be, while the Bot it introduces is still being picked.
 *
 * A message sent from home opens a conversation before a Bot is chosen (`/start/$startId`). The
 * conversation it becomes has this intro above the message, and lands scrolled to its end, so the
 * message sits where the end of the scroll puts it. Without something in the intro's place above
 * it, the placeholder had nothing to scroll and drew the message at the top, and the message
 * dropped 48px when the conversation arrived. The same footprint as `ConversationIntro`, line for
 * line, so the conversation that replaces it moves nothing but the orb and the words coming in.
 */
export function ConversationIntroPlaceholder() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  return (
    <div
      aria-hidden
      className={`flex items-center gap-5 pt-4 pb-2 ${HALO_ROOM}`}
    >
      <div className="relative isolate grid shrink-0 place-items-center">
        <div className="orb-pattern" />
        <ShimmerBar h={96} round w={96} />
      </div>
      <div className="min-w-0 flex-1">
        {/* The heading's line, then two lines of role, as `line-clamp-2` allows. */}
        <div className="flex h-8 items-center">
          <ShimmerBar h={22} w={192} />
        </div>
        <div className="mt-1 flex h-12 max-w-[60ch] flex-col justify-around">
          <ShimmerBar h={12} />
          <ShimmerBar h={12} w="66%" />
        </div>
        {personal ? null : (
          <div className="mt-3 flex">
            <ShimmerBar h={24} round w={64} />
          </div>
        )}
      </div>
    </div>
  );
}
