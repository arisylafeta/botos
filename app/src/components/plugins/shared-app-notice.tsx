import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FieldError,
  InlineNotice,
} from "@/components/connections/liquid-parts";
import { Button } from "@/components/ui/button";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  botSharedAppsQueryOptions,
  requestSharedUseMutationOptions,
} from "@/lib/plugins/shared-use";

/**
 * What changing who can reach a Bot means for the shared accounts it uses, said BEFORE the change.
 *
 * An administrator's change is its own approval, so they are told that and nothing is asked of them.
 * Anybody else is told plainly that the shared calls will be refused until an administrator agrees,
 * and is given the one button that asks — the alternative being that the first person to find out
 * is whoever the refused call was for.
 */
export function SharedAppNotice({
  botId,
  reason,
}: {
  botId: string;
  reason: "publish" | "trigger";
}) {
  const queryClient = useQueryClient();
  const me = useQuery(currentUserQueryOptions()).data;
  const shared = useQuery(botSharedAppsQueryOptions(botId));
  const ask = useMutation(requestSharedUseMutationOptions(queryClient));
  const apps = shared.data?.apps ?? [];
  if (apps.length === 0) return null;

  if (isOrganizationAdmin(me?.role)) {
    return (
      <div className="flex flex-col gap-2">
        {apps.map((app) => (
          <InlineNotice key={app.serverId} quiet tone="info">
            Saving also lets everyone who can use this Bot use the shared{" "}
            {app.title} account.
          </InlineNotice>
        ))}
      </div>
    );
  }

  const waiting = new Set(
    (shared.data?.pending ?? []).map((request) => request.serverId),
  );
  return (
    <div className="flex flex-col gap-2 empty:hidden">
      {apps.map((app) =>
        waiting.has(app.serverId) ? (
          <InlineNotice key={app.serverId} quiet tone="info">
            Waiting for an admin to approve the shared {app.title} account.
          </InlineNotice>
        ) : app.covered ? null : (
          <InlineNotice
            action={
              <Button
                aria-label={`Request approval for ${app.title}`}
                disabled={ask.isPending}
                onClick={() =>
                  ask.mutate({ botId, serverId: app.serverId, reason })
                }
                size="sm"
                type="button"
                variant="secondary"
              >
                Request approval
              </Button>
            }
            key={app.serverId}
            quiet
            tone="warning"
          >
            This Bot can't use the shared {app.title} account until an admin
            approves who can use the Bot.
          </InlineNotice>
        ),
      )}
      {ask.error ? <FieldError>{ask.error.message}</FieldError> : null}
    </div>
  );
}
