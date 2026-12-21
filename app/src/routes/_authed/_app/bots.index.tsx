import {
  IconBook,
  IconBrain,
  IconChevronRight,
  IconPlus,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { BotRoster } from "@/components/bots/bot-roster";
import {
  WorkspaceGrid,
  WorkspaceSection,
  WorkspaceShell,
  workspaceCardClasses,
} from "@/components/layout/workspace-shell";
import { PrimaryButton } from "@/components/liquid";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";

/** Just longer than the sheet's 200ms exit, so it has finished sliding away before the page changes. */
const SHEET_CLOSE_MS = 240;

/** Creating a Bot is a search-parameter state, so the roster stays mounted and Back closes it. */
export const Route = createFileRoute("/_authed/_app/bots/")({
  validateSearch: z.object({ new: z.boolean().optional() }),
  component: BotsPage,
});

function BotsPage() {
  const { new: creating } = Route.useSearch();
  const navigate = Route.useNavigate();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  // The Bots on the person's list (hidden ones aside), from the roster's own read.
  const count = useQuery(agentListQueryOptions()).data?.length;
  return (
    <WorkspaceShell
      action={
        <PrimaryButton
          asChild
          className="shrink-0 font-medium"
          icon={<IconPlus />}
          iconPosition="start"
          size="sm"
        >
          {/* A link, said as one: the button underneath would call an anchor a button. */}
          <Link role="link" search={{ new: true }} to="/bots">
            New Bot
          </Link>
        </PrimaryButton>
      }
      count={count}
      description={
        personal
          ? "Your Bots for everyday work."
          : "Manage your Bots and access those shared with you."
      }
      title="Bots"
    >
      <BotRoster />
      <WhatYourBotsLearn />
      <NewBotSheet
        onClose={() => void navigate({ search: {} })}
        onCreated={(agentId) => {
          /*
           * Close first, then go. Navigating straight to the Bot unmounted this page with the sheet
           * still on it, so it vanished instead of sliding away. Replacing the `?new` entry means Back
           * from the new Bot lands on the roster, not on an empty sheet.
           */
          void navigate({ replace: true, search: {} });
          window.setTimeout(
            () =>
              void navigate({
                params: { agentId },
                search: {},
                to: "/bots/$agentId",
              }),
            SHEET_CLOSE_MS,
          );
        }}
        open={creating === true}
      />
    </WorkspaceShell>
  );
}

/**
 * Learns, the pair of Memory and Skills, beneath the Bots themselves: what every Bot knows about you
 * and how to do things. Both have their own page in the main menu. No Memory row where OpenBot doesn't
 * offer memory (see `offersMemory`).
 */
function WhatYourBotsLearn() {
  const memory = useOffersMemory();
  return (
    <WorkspaceSection title="What your Bots learn">
      <WorkspaceGrid cols={2}>
        {memory ? (
          <LearnCard
            description="Your Bots remember facts about you and your work here."
            icon={IconBrain}
            title="Memory"
            to="/memory"
          />
        ) : null}
        <LearnCard
          description="Step-by-step instructions you wrote, taught or your Bots learned."
          icon={IconBook}
          title="Skills"
          to="/skills"
        />
      </WorkspaceGrid>
    </WorkspaceSection>
  );
}

function LearnCard({
  description,
  icon: Icon,
  title,
  to,
}: {
  description: string;
  icon: typeof IconBook;
  title: string;
  to: "/memory" | "/skills";
}) {
  return (
    <Link
      className={workspaceCardClasses({
        className: "flex items-center gap-3 py-3.5",
        interactive: true,
      })}
      to={to}
    >
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-foreground/[0.06] text-foreground/75"
      >
        <Icon className="size-[18px]" stroke={1.75} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium text-[13.5px] leading-[18px] tracking-[-0.005em]">
          {title}
        </span>
        <span className="mt-0.5 block truncate text-[12px] text-muted-foreground leading-4">
          {description}
        </span>
      </span>
      <IconChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground/60 transition-transform duration-150 ease-out group-hover/card:translate-x-0.5 motion-reduce:transition-none"
      />
    </Link>
  );
}
