// app/src/components/plugins/account-mode-dialog.tsx
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FieldError } from "@/components/connections/liquid-parts";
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
  accountModePreview,
  setAccountModeMutationOptions,
} from "@/lib/apps/mutations";
import { approvalNamesTeam, describeApproval } from "@/lib/plugins/shared-use";
import { teamListQueryOptions } from "@/lib/teams/queries";

/**
 * The one moment an administrator decides between people's own accounts and one shared account.
 *
 * WHAT GOES IS NAMED BEFORE THE BUTTON, from the server's own dry run, so the count on screen is the
 * count that will be revoked — and each Bot's approval is listed as it will be written, because that
 * is the decision being made on their behalf, not a detail of it.
 */
export function AccountModeDialog({
  serverId,
  title,
  target,
  open,
  onOpenChange,
  names = {},
}: {
  serverId: string;
  title: string;
  target: "personal" | "shared";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  names?: Record<string, string>;
}) {
  const queryClient = useQueryClient();
  /**
   * Kept out of the `["plugins", …]` family on purpose. `invalidatePlugins` — which every plugin
   * write, including the switch below, runs `onSettled` — invalidates by that prefix, and this
   * dialog stays mounted and enabled through its own confirm. Sharing the prefix would have the
   * switch's own settle re-fire this dry run a moment after the real write, so the last request the
   * dialog sent would read as a second preview rather than the switch that just happened.
   */
  const preview = useQuery({
    queryKey: ["account-mode", serverId, target],
    queryFn: () => accountModePreview(serverId, target),
    enabled: open,
  });
  // A Bot's approval keeps a team's id; its name comes from the organization's teams, read once.
  const teams = useQuery({
    ...teamListQueryOptions(),
    enabled:
      open &&
      (preview.data?.bots ?? []).some((bot) => approvalNamesTeam(bot.exposure)),
  }).data?.teams;
  const change = useMutation({
    ...setAccountModeMutationOptions(queryClient),
    onSuccess: () => onOpenChange(false),
  });
  const count = preview.data?.wouldRevoke.count ?? 0;
  const goes =
    preview.data?.wouldRevoke.holder === "deployment"
      ? count > 0
        ? "The shared account will be disconnected."
        : "No shared account is connected."
      : `${count} personal ${count === 1 ? "account" : "accounts"} will be disconnected.`;
  const action =
    target === "shared" ? `Make ${title} shared` : `Make ${title} personal`;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {target === "shared"
              ? `Share one ${title} account?`
              : `Give everyone their own ${title} account?`}
          </DialogTitle>
          <DialogDescription>
            {preview.data ? goes : "Checking what this would change…"}
          </DialogDescription>
        </DialogHeader>
        {target === "shared" ? (
          <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto text-sm">
            <p className="text-pretty">
              Everyone using a Bot with this app will act as this one account.
            </p>
            {preview.data?.bots.length ? (
              <ul className="liquid-inset flex flex-col gap-1.5 rounded-[var(--radius-lg)] px-3 py-2.5">
                {preview.data.bots.map((bot) => (
                  <li className="text-pretty" key={bot.botId}>
                    <span className="font-medium">
                      {names[bot.botId] ?? bot.botId}
                    </span>
                    <span className="text-muted-foreground">
                      : {describeApproval(bot.exposure, teams)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </DialogBody>
        ) : null}
        {preview.error || change.error ? (
          <FieldError className="mt-4">
            {(change.error ?? preview.error)?.message}
          </FieldError>
        ) : null}
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={!preview.data || change.isPending}
            onClick={() => change.mutate({ serverId, mode: target })}
            size="sm"
            variant="destructive"
          >
            {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
