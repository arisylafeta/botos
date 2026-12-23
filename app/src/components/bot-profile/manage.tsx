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
import { BotRows, InlineError } from "@/components/bots/liquid";
import { PageSection } from "@/components/layout/page-shell";
import {
  GlassSwitch,
  Loading,
  ShimmerBar,
  useConfirm,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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

export function ResetDialog({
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
  const confirm = async () => {
    try {
      await reset.mutateAsync(agent.id);
    } catch {
      // Said in the dialog, which stays for another try.
      return;
    }
    onOpenChange(false);
    toast.add({
      title: `${agent.name} starts fresh with you`,
      type: "success",
    });
  };
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && reset.isPending) return;
        if (!next) reset.reset();
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent className="max-w-md" showCloseButton={false}>
        <DialogHeader className="pr-0">
          <DialogTitle>Reset {agent.name}?</DialogTitle>
          <DialogDescription>
            {personal
              ? `This deletes what ${agent.name} has with you. You can't undo this.`
              : `This deletes what ${agent.name} has with you. Other people's conversations and data stay. You can't undo this.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="gap-2 text-sm leading-5">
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
            <>
              {nothing ? (
                <p>There's nothing of yours to delete.</p>
              ) : (
                <ul className="liquid-inset grid gap-1 rounded-[12px] px-3.5 py-2.5 tabular-nums">
                  {lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
              {plan.data.sharedConversationsKept > 0 ? (
                <p className="text-muted-foreground">
                  {plan.data.sharedConversationsKept} conversation
                  {plan.data.sharedConversationsKept === 1 ? " is" : "s are"}{" "}
                  shared with other people or Bots and will be kept.
                </p>
              ) : null}
              {/* Where memory isn't offered there are no memories to keep (see `offersMemory`). */}
              {memory ? (
                <p className="text-muted-foreground">
                  Memories you told a Bot yourself are kept.
                </p>
              ) : null}
            </>
          )}
          {reset.error ? (
            <p className="text-destructive" role="alert">
              {reset.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="max-sm:*:flex-1">
          <Button
            disabled={reset.isPending}
            onClick={() => onOpenChange(false)}
            variant="outline"
          >
            Cancel
          </Button>
          {/* They chose Reset, so the answer that confirms it is the main action, not a red one. */}
          <Button
            aria-busy={reset.isPending || undefined}
            disabled={!plan.data || nothing || reset.isPending}
            onClick={() => void confirm()}
          >
            {reset.isPending ? "Resetting…" : "Delete and Reset"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
  const { confirm, dialog: confirmDialog } = useConfirm();
  const memory = useOffersMemory();
  const personal = usePersonal();
  // Said only where somebody else has a list of their own.
  const onlyYours = personal ? "" : " Only your list changes.";
  const error =
    setPinned.error ?? setHidden.error ?? duplicate.error ?? remove.error;
  // An administrator put it in this person's list; it stays pinned and cannot be hidden.
  const assigned = agent.assignedToMe === true;
  const askToDelete = async () => {
    const agreed = await confirm({
      title: `Delete ${agent.name}?`,
      description: personal
        ? "You can still read your conversations with it, but it can't reply. You can't undo this."
        : "It's deleted for everyone. You can't undo this.",
      confirmLabel: "Delete Bot",
      tone: "destructive",
    });
    if (!agreed) return;
    // A refusal is said above the rows, where the other errors of this section are.
    await remove.mutateAsync(agent.id).then(onDeleted, () => undefined);
  };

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
              aria-busy={setPinned.isPending || undefined}
              aria-label="Pinned"
              checked={agent.pinned || assigned}
              disabled={assigned}
              onCheckedChange={(pinned) =>
                setPinned.mutate({ agentId: agent.id, pinned })
              }
              readOnly={setPinned.isPending}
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
              aria-busy={setHidden.isPending || undefined}
              aria-label="Hidden"
              checked={agent.hidden}
              disabled={assigned}
              onCheckedChange={(hidden) =>
                setHidden.mutate(
                  { agentId: agent.id, hidden },
                  { onSuccess: () => (hidden ? onHidden() : undefined) },
                )
              }
              readOnly={setHidden.isPending}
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
                <button
                  disabled={remove.isPending}
                  onClick={() => void askToDelete()}
                  type="button"
                />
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
      {confirmDialog}
    </PageSection>
  );
}
