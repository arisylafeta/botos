import {
  IconChevronRight,
  IconCopy,
  IconEyeOff,
  IconPin,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { GlassPane, PANE_SOLID } from "@/components/bots/glass-pane";
import { GlassSwitch } from "@/components/bots/glass-switch";
import { BotRows, InlineError } from "@/components/bots/liquid";
import { PageSection } from "@/components/layout/page-shell";
import { Loading, ShimmerBar } from "@/components/liquid";
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogTitle,
} from "@/components/liquid-glass/glass-dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/toast";
import {
  deleteAgentMutationOptions,
  duplicateAgentMutationOptions,
  setAgentHiddenMutationOptions,
  setAgentPinnedMutationOptions,
} from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { resetBotMutationOptions } from "@/lib/bot-lifecycle/mutations";
import {
  botResetPlanQueryOptions,
  type ResetPlan,
} from "@/lib/bot-lifecycle/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * Whether this is the personal edition, where one person uses OpenBot. Nobody else has a Bots list
 * or a conversation with a Bot there, so the rows below say nothing about other people.
 */
function usePersonal(): boolean {
  return (
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal"
  );
}

/** Each count the notice lists, in the words the person reads, skipping the kinds with nothing. */
function resetLines(plan: ResetPlan): string[] {
  const lines: [number, string, string][] = [
    [plan.conversations, "conversation", "conversations"],
    [plan.memorySources, "memory source", "memory sources"],
    [plan.memories, "imported memory", "imported memories"],
    [plan.routines, "routine", "routines"],
    [plan.responsibilities, "goal", "goals"],
    [plan.followUps, "scheduled follow-up", "scheduled follow-ups"],
    [plan.formedMemories, "memory it formed", "memories it formed"],
    [plan.backgroundResearch, "background research", "background research"],
    [plan.standingApprovals, "standing permission", "standing permissions"],
  ];
  return lines
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
}

function ResetDialog({
  agent,
  onOpenChange,
  open,
}: {
  agent: AgentProfile;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const plan = useQuery({
    ...botResetPlanQueryOptions(agent.id),
    enabled: open,
  });
  const reset = useMutation(resetBotMutationOptions(queryClient));
  const memory = useOffersMemory();
  const personal = usePersonal();
  const lines = plan.data ? resetLines(plan.data) : [];
  const nothing = plan.data !== undefined && lines.length === 0;
  return (
    <GlassDialog alert onOpenChange={onOpenChange} open={open}>
      <GlassPane>
        <GlassDialogTitle>Reset {agent.name}?</GlassDialogTitle>
        <GlassDialogDescription>
          {personal
            ? `This deletes what ${agent.name} has with you. You can't undo this.`
            : `This deletes what ${agent.name} has with you. Other people's conversations and data stay. You can't undo this.`}
        </GlassDialogDescription>
        {/* The pane never scrolls: the list does, inside its own box. */}
        <div className="max-h-[40svh] min-h-0 overflow-y-auto text-sm leading-5">
          {plan.isPending ? (
            <Loading
              className="grid gap-2 py-1"
              label="Checking what a reset deletes"
            >
              <ShimmerBar h={12} w="62%" />
              <ShimmerBar h={12} w="48%" />
              <ShimmerBar h={12} w="55%" />
            </Loading>
          ) : plan.error ? (
            <p className="text-destructive" role="alert">
              Couldn't check what a reset would delete. Try again.
            </p>
          ) : (
            <div className="grid gap-2">
              {nothing ? (
                <p>There's nothing of yours to delete.</p>
              ) : (
                <ul className="grid gap-1 rounded-[12px] bg-current/[0.06] px-3.5 py-2.5 tabular-nums">
                  {lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              {plan.data.sharedConversationsKept > 0 ? (
                <p className="opacity-70">
                  {plan.data.sharedConversationsKept} conversation
                  {plan.data.sharedConversationsKept === 1 ? " is" : "s are"}{" "}
                  shared with other people or Bots and will be kept.
                </p>
              ) : null}
              {/* Where memory isn't offered there are no memories to keep (see `offersMemory`). */}
              {memory ? (
                <p className="opacity-70">
                  Memories you told a Bot yourself are kept.
                </p>
              ) : null}
            </div>
          )}
          {reset.error ? (
            <p className="mt-2 text-destructive" role="alert">
              {reset.error.message}
            </p>
          ) : null}
        </div>
        <GlassDialogFooter>
          <GlassDialogClose>Cancel</GlassDialogClose>
          {/* They chose Reset, so the answer that confirms it is the main action, not a red one. */}
          <GlassDialogClose
            action={async () => {
              await reset.mutateAsync(agent.id);
              toast.add({
                title: `${agent.name} starts fresh with you`,
                type: "success",
              });
            }}
            disabled={!plan.data || nothing || reset.isPending}
            className={PANE_SOLID}
            variant="solid"
          >
            {reset.isPending ? "Resetting…" : "Delete and Reset"}
          </GlassDialogClose>
        </GlassDialogFooter>
      </GlassPane>
    </GlassDialog>
  );
}

/**
 * What can be done to a Bot: pin and hide (the person's own list only), duplicate, reset what it
 * has with this person, and, for whoever may manage it, delete it. The personal edition has one
 * person, so there the rows don't mention anybody else's list or conversations.
 *
 * Navigation is the caller's: hiding and deleting leave the page, duplicating opens the copy.
 */
export function ManageSection({
  agent,
  onHidden,
  onDuplicated,
  onDeleted,
}: {
  agent: AgentProfile;
  onHidden: () => void;
  onDuplicated: (copyId: string) => void;
  onDeleted: () => void;
}) {
  const setPinned = useMutation(setAgentPinnedMutationOptions(queryClient));
  const setHidden = useMutation(setAgentHiddenMutationOptions(queryClient));
  const duplicate = useMutation(duplicateAgentMutationOptions(queryClient));
  const remove = useMutation(deleteAgentMutationOptions(queryClient));
  const [resetOpen, setResetOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const memory = useOffersMemory();
  const personal = usePersonal();
  // Said only where somebody else has a list of their own.
  const onlyYours = personal ? "" : " Only your list changes.";
  const error = setPinned.error ?? setHidden.error ?? duplicate.error;
  // An administrator put it in this person's list; it stays pinned and cannot be hidden.
  const assigned = agent.assignedToMe === true;

  return (
    <PageSection title="Manage">
      {error ? <InlineError>{error.message}</InlineError> : null}
      <BotRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconPin />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Pinned</ItemTitle>
            <ItemDescription>
              {assigned
                ? "An admin assigned it to you. It stays at the top of your Bots list."
                : agent.pinned
                  ? `At the top of your Bots list.${onlyYours}`
                  : `Keep it at the top of your Bots list.${onlyYours}`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <GlassSwitch
              aria-label="Pinned"
              checked={agent.pinned || assigned}
              disabled={assigned}
              onCheckedChange={(pinned) =>
                setPinned.mutate({ agentId: agent.id, pinned })
              }
              pending={setPinned.isPending}
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconEyeOff />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Hidden</ItemTitle>
            <ItemDescription>
              {assigned
                ? "An admin assigned it to you. You can't hide it."
                : agent.hidden
                  ? `Under Hidden on your Bots list.${onlyYours}`
                  : `Take it off your Bots list.${onlyYours}`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <GlassSwitch
              aria-label="Hidden"
              checked={agent.hidden}
              disabled={assigned}
              onCheckedChange={async (hidden) => {
                await setHidden.mutateAsync({ agentId: agent.id, hidden });
                if (hidden) onHidden();
              }}
              pending={setHidden.isPending}
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item
          render={
            <button
              disabled={duplicate.isPending}
              onClick={async () =>
                onDuplicated((await duplicate.mutateAsync(agent.id)).id)
              }
              type="button"
            />
          }
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconCopy />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Duplicate</ItemTitle>
            <ItemDescription>
              Make your own copy. Its conversations and keys aren't copied.
            </ItemDescription>
          </ItemContent>
        </Item>
        <Separator />
        <Item
          render={<button onClick={() => setResetOpen(true)} type="button" />}
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconRefresh />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>Reset</ItemTitle>
            <ItemDescription>
              {/* Where memory isn't offered a Bot remembers nothing to delete (see `offersMemory`). */}
              {memory
                ? "Delete your conversations with it, what it remembers for you, and its scheduled work. You'll see the list first."
                : "Delete your conversations with it and its scheduled work. You'll see the list first."}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
        {agent.canManage ? (
          <>
            <Separator />
            <Item
              render={
                <button onClick={() => setDeleteOpen(true)} type="button" />
              }
              size="sm"
            >
              <ItemMedia className="text-destructive" variant="icon">
                <IconTrash />
              </ItemMedia>
              <ItemContent>
                <ItemTitle className="text-destructive">Delete</ItemTitle>
                <ItemDescription>
                  {/* A deleted Bot's conversations stay readable (channel-chat.tsx says so there). */}
                  {personal
                    ? "Deletes it. You can still read your conversations with it. You can't undo this."
                    : "Deletes it for everyone. You can't undo this."}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </>
        ) : null}
      </BotRows>
      <ResetDialog agent={agent} onOpenChange={setResetOpen} open={resetOpen} />
      <GlassDialog alert onOpenChange={setDeleteOpen} open={deleteOpen}>
        <GlassPane>
          <GlassDialogTitle>Delete {agent.name}?</GlassDialogTitle>
          <GlassDialogDescription>
            {personal
              ? "You can still read your conversations with it, but it can't reply. You can't undo this."
              : "It's deleted for everyone. You can't undo this."}
          </GlassDialogDescription>
          {remove.error ? (
            <p className="text-destructive text-sm" role="alert">
              {remove.error.message}
            </p>
          ) : null}
          <GlassDialogFooter>
            <GlassDialogClose>Cancel</GlassDialogClose>
            <GlassDialogClose
              action={async () => {
                await remove.mutateAsync(agent.id);
                onDeleted();
              }}
              disabled={remove.isPending}
              className={PANE_SOLID}
              variant="solid"
            >
              {remove.isPending ? "Deleting…" : "Delete"}
            </GlassDialogClose>
          </GlassDialogFooter>
        </GlassPane>
      </GlassDialog>
    </PageSection>
  );
}
