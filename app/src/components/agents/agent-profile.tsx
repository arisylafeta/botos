import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { InlineError, LIQUID_INSET } from "@/components/bots/liquid";
import { Loading, Pill, PrimaryButton, ShimmerBar } from "@/components/liquid";
import { GlassButton } from "@/components/liquid-glass";
import { useGlassTheme } from "@/hooks/use-glass-theme";
import { agentQueryOptions } from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { cn } from "@/lib/utils";

/** The panel's own shape while the Bot loads: same boxes, same heights, so nothing moves. */
function ProfileShimmer() {
  return (
    <Loading label="Loading this Bot">
      <div className="flex w-full flex-col gap-6 p-6">
        <div className="flex flex-col items-center gap-3">
          <ShimmerBar h={72} round w={72} />
          <div className="flex w-full flex-col items-center gap-2">
            <ShimmerBar h={20} w={168} />
            <ShimmerBar h={12} w={112} />
          </div>
          <ShimmerBar h={20} round w={64} />
        </div>
        <ShimmerBar h={96} radius={12} />
        <div className="flex flex-col gap-2">
          <ShimmerBar h={36} round />
          <ShimmerBar h={36} round />
        </div>
      </div>
    </Loading>
  );
}

/**
 * Who this coworker is, beside a conversation with it.
 *
 * A card, not a control panel: the panel answers "who am I talking to" — avatar, name, role — and
 * everything that changes the coworker lives in its own dialog, opened from the one button here.
 * It used to duplicate that dialog's whole surface (edit form, tokens, grants, delete), which made
 * two places to maintain and a sidebar that scrolled past the conversation it sat beside.
 */
export function AgentProfile({
  agentId,
  footer,
}: {
  agentId: string;
  /** What the panel offers about the conversation rather than the Bot, set apart below it. */
  footer?: ReactNode;
}) {
  /** The full dialog, opened over the chat rather than navigating away from it. */
  const navigate = useNavigate();
  const glassTheme = useGlassTheme();
  const agent = useQuery(agentQueryOptions(agentId));

  if (agent.isPending) {
    return <ProfileShimmer />;
  }
  if (agent.error || !agent.data) {
    return (
      <div className="w-full p-6">
        <InlineError
          className="mt-0"
          onRetry={() => void agent.refetch()}
          retrying={agent.isFetching}
        >
          Couldn't load this Bot.
        </InlineError>
      </div>
    );
  }

  const profile = agent.data;

  return (
    <div className="flex w-full flex-col gap-6 p-6">
      <header className="flex flex-col items-center gap-3 text-center">
        <AbstractAvatar
          name={profile.name}
          seed={profile.avatarSeed}
          size={72}
        />
        <div className="flex w-full flex-col items-center gap-0.5">
          <h1 className="w-full text-balance break-words font-semibold text-xl leading-tight tracking-[-0.018em]">
            {profile.name}
          </h1>
          {profile.title && (
            <p className="w-full text-balance text-sm text-muted-foreground">
              {shownSubtitle(profile.title)}
            </p>
          )}
        </div>

        <div className="flex flex-wrap justify-center gap-1.5">
          <Pill>{profile.visibility === "private" ? "Private" : "Public"}</Pill>
          {profile.systemOwned ? <Pill>System owned</Pill> : null}
        </div>
      </header>

      {/* An inset group, with its label inside: the panel is the surface, so no card of its own. */}
      <section className={cn(LIQUID_INSET, "grid gap-1.5 rounded-[12px] p-4")}>
        <h2 className="font-medium text-muted-foreground text-xs">
          What it does
        </h2>
        <p className="whitespace-pre-wrap text-pretty break-words text-sm leading-relaxed">
          {profile.roleDescription}
        </p>
      </section>

      <div className="flex flex-col gap-2">
        <PrimaryButton
          className="w-full"
          onClick={() =>
            void navigate({ search: { agent: agentId }, to: "/channel/new" })
          }
          size="sm"
        >
          New conversation
        </PrimaryButton>
        <GlassButton
          asChild
          className="w-full font-medium"
          key={glassTheme}
          material="clear"
          size="sm"
        >
          <Link params={{ agentId }} to="/bots/$agentId">
            Open {profile.name}
          </Link>
        </GlassButton>
      </div>
      {footer ? (
        // Space, not a rule: what follows is about the conversation and stands apart by its gap.
        <div className="pt-2">{footer}</div>
      ) : null}
    </div>
  );
}
