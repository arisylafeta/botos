import { IconChevronRight, IconUserCircle } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { InlineNotice } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { updateProfileNameMutationOptions } from "@/lib/auth/mutations";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { queryClient } from "@/query-client";

/**
 * Saves the person's display name, refreshes who they are, then runs `onSaved`. Shared by this form
 * and onboarding's name step, which draws its own button.
 */
export function useSaveProfileName(onSaved?: () => void | Promise<void>) {
  const options = updateProfileNameMutationOptions(queryClient);
  return useMutation({
    ...options,
    // Chained rather than left to the call site: the save stays pending until `onSaved` is done,
    // which is what keeps onboarding's button on Saving… while completion is saved. Declaring an
    // `onSuccess` over the spread replaces the factory's, so it is called first, by hand.
    onSuccess: async (...args) => {
      await options.onSuccess?.(...args);
      await onSaved?.();
    },
  });
}

/**
 * The name field and Save name. Inside the row's dialog (`inDialog`) the buttons are the dialog's
 * footer, Cancel then Save name; anywhere else, one plain button.
 */
export function ProfileNameForm({
  initialName = "",
  onSaved,
  inDialog = false,
}: {
  initialName?: string;
  onSaved?: () => void | Promise<void>;
  inDialog?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? initialName;
  const save = useSaveProfileName(onSaved);
  return (
    <form
      className="flex w-full flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && !save.isPending) save.mutate(name.trim());
      }}
    >
      <label className="font-medium text-sm" htmlFor={id}>
        Name
      </label>
      <Input
        id={id}
        autoComplete="name"
        maxLength={100}
        required
        value={name}
        disabled={save.isPending}
        onChange={(event) => {
          setDraft(event.target.value);
          save.reset();
        }}
      />
      {save.error && <InlineNotice>{save.error.message}</InlineNotice>}
      {save.isSuccess && (
        <p role="status" className="text-sm text-muted-foreground">
          Your name has been saved.
        </p>
      )}
      {inDialog ? (
        <DialogFooter className="mt-3">
          <DialogClose render={<Button type="button" variant="outline" />}>
            Cancel
          </DialogClose>
          <Button
            aria-busy={save.isPending || undefined}
            disabled={!name.trim() || save.isPending}
            type="submit"
          >
            {save.isPending ? "Saving…" : "Save name"}
          </Button>
        </DialogFooter>
      ) : (
        <Button
          className="mt-2 self-end"
          disabled={!name.trim() || save.isPending}
          type="submit"
        >
          {save.isPending ? "Saving…" : "Save name"}
        </Button>
      )}
    </form>
  );
}

/**
 * The person's name as a row on General: the name itself, and a dialog to change it. A free-text value is a summary
 * and a dialog on these screens, so the page reads as a list of answers rather than a form.
 */
export function NameRow() {
  const { data: user } = useQuery(currentUserQueryOptions());
  const [open, setOpen] = useState(false);
  const name = user && !user.needsName ? (user.name ?? "") : "";
  return (
    <>
      <Item
        render={<button onClick={() => setOpen(true)} type="button" />}
        size="sm"
      >
        <ItemMedia variant="icon">
          <IconUserCircle />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>Name</ItemTitle>
          <ItemDescription>{name || "Not set yet."}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <IconChevronRight className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      {/*
       * The liquid float, not a pane drawn in WebGL: a glass pane redraws on every keystroke in a
       * field inside it (measured in docs/liquid-ui/reviews/E-round-3.md). Questions with nothing
       * to type are the glass ones (`useConfirm`).
       */}
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Your name</DialogTitle>
            <DialogDescription>
              Choose the name Supabots shows for you.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {user ? (
              <ProfileNameForm
                inDialog
                initialName={name}
                key={user.id}
                onSaved={() => setOpen(false)}
              />
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
