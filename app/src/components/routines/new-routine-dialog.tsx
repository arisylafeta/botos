import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NewRoutineForm } from "./new-routine-page";

/**
 * New routine, in place: the same form as `/routines/new`, over whatever the person is looking at.
 *
 * A finished create closes it and leaves them where they were; the create refreshes the routines
 * queries, so the list behind it shows the new one. While the writes are on their way it can't be
 * closed, as the page's Cancel can't be pressed then: closing would hide what they answer.
 */
export function NewRoutineDialog({
  open,
  onOpenChange,
  agentId,
  channelId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId?: string;
  channelId?: string;
  onCreated?: (agentId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const close = () => onOpenChange(false);
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>New routine</DialogTitle>
          <DialogDescription>
            Pick a Bot, say what it should do, and choose when it starts.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted per opening, so each one starts empty. */}
        {open ? (
          <NewRoutineForm
            agentId={agentId}
            channelId={channelId}
            dialog={{ onBusyChange: setBusy, onClose: close, onCreated }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
