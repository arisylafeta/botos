import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { channelKeys } from "@/lib/channels/queries";
import { createGroupMutationOptions } from "@/lib/groups";
import { ChannelAvatar } from "./avatar";

/** The server's cap on a chosen name, `MAX_CHOSEN_TITLE_GRAPHEMES`. */
const MAX_NAME_LENGTH = 60;

/**
 * Starts a group: an optional name and two or more Bots, answering in the order they were picked.
 *
 * The group opens empty, like a new thread in a messaging app, and its first message is written in
 * the group itself. Unnamed, it is called by its Bots' names until somebody renames it.
 */
export function NewGroupDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After it opens, e.g. to close a phone's sidebar sheet. */
  onCreated?: (channelId: string) => void;
}) {
  const formId = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const bots = useQuery(agentListQueryOptions());
  const create = useMutation(createGroupMutationOptions(queryClient));
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [wasOpen, setWasOpen] = useState(open);
  // Each opening starts blank: a group abandoned last time is not this one.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setName("");
      setPicked([]);
      create.reset();
    }
  }

  const toggle = (agentId: string, on: boolean) =>
    setPicked((current) =>
      on
        ? current.includes(agentId)
          ? current
          : [...current, agentId]
        : current.filter((id) => id !== agentId),
    );

  const ready = picked.length >= 2 && !create.isPending;

  const submit = async () => {
    if (!ready) return;
    try {
      const channel = await create.mutateAsync({
        agentIds: picked,
        title: name.trim() || undefined,
      });
      queryClient.setQueryData(channelKeys.detail(channel.id), channel);
      onOpenChange(false);
      onCreated?.(channel.id);
      await navigate({
        to: "/group/$channelId",
        params: { channelId: channel.id },
      });
    } catch {
      // Shown below from the mutation; the dialog stays open with what was picked.
    }
  };

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New group</DialogTitle>
          <DialogDescription>
            Pick two or more Bots. They answer in the order you pick them.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <form
            className="flex flex-col gap-4"
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Field>
              <FieldLabel htmlFor={`${formId}-name`}>Group name</FieldLabel>
              <Input
                autoComplete="off"
                autoFocus
                disabled={create.isPending}
                id={`${formId}-name`}
                maxLength={MAX_NAME_LENGTH}
                onChange={(event) => setName(event.target.value)}
                placeholder="Name this group (optional)"
                value={name}
              />
            </Field>
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1.5 font-medium text-sm">Bots</legend>
              {bots.isPending ? (
                <p className="px-1 text-muted-foreground text-sm">
                  Loading your Bots…
                </p>
              ) : (bots.data?.length ?? 0) < 2 ? (
                <p className="px-1 text-muted-foreground text-sm">
                  A group needs at least two Bots. Create another Bot first.
                </p>
              ) : (
                <div className="-mx-1 flex max-h-64 flex-col gap-0.5 overflow-y-auto px-1 py-0.5">
                  {bots.data?.map((bot) => {
                    const order = picked.indexOf(bot.id);
                    const checkboxId = `${formId}-bot-${bot.id}`;
                    return (
                      <label
                        className="flex cursor-pointer items-center gap-3 rounded-[10px] px-2 py-1.5 transition-colors duration-fast ease-out hover:bg-surface-hover"
                        htmlFor={checkboxId}
                        key={bot.id}
                      >
                        <Checkbox
                          checked={order >= 0}
                          disabled={create.isPending}
                          id={checkboxId}
                          onCheckedChange={(on) => toggle(bot.id, on)}
                        />
                        <span className="flex size-7 shrink-0 items-center justify-center overflow-visible">
                          <ChannelAvatar participantIds={[bot.id]} size={28} />
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium text-[13px]">
                          {bot.name}
                        </span>
                        {order >= 0 ? (
                          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                            {order + 1}
                          </span>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
              )}
            </fieldset>
          </form>
          {create.error ? (
            <p className="mt-3 text-destructive text-sm" role="alert">
              {create.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button disabled={!ready} form={formId} size="sm" type="submit">
            {create.isPending ? "Creating…" : "Create group"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
