import {
  IconDeviceDesktopOff,
  IconKey,
  IconLockOff,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import { useConfirm } from "@/components/liquid";
import { InlineNotice } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { ClientError } from "@/lib/client";
import { useNoBotComputers } from "@/lib/deployment/queries";
import { deleteSavedLoginMutationOptions } from "@/lib/passwords/mutations";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/** A day, short: "Dec 12", with the year only when it is not this one. */
const DAY = {
  format(date: Date) {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year:
        date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    }).format(date);
  },
};

/**
 * The logins you saved from a private sign-in form, as the Vault's Logins section.
 *
 * The site and username only: a password is write-only, and this list can delete one but never show
 * it. A saved login is used only when you confirm it in a sign-in form.
 */
export function SavedLogins() {
  const logins = useQuery(savedLoginsQueryOptions());
  const noComputers = useNoBotComputers();
  const remove = useMutation(deleteSavedLoginMutationOptions(queryClient));
  // A deleted login cannot be brought back (the password was never shown), so it is asked first.
  const { confirm, dialog } = useConfirm();
  return (
    <>
      {dialog}
      {logins.isPending ? (
        <LoadingRows label="Loading your saved logins" rows={2} />
      ) : logins.error instanceof ClientError && logins.error.status === 404 ? (
        // No Bot computer, so no sign-in form and nowhere a login is saved: nothing to retry.
        <PageEmpty icon={IconKey} title="No saved logins yet">
          Logins are saved when you sign a Bot in on its computer. This Supabots
          has no Bot computer yet.
        </PageEmpty>
      ) : logins.error ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => void logins.refetch()}
          retrying={logins.isRefetching}
        >
          Couldn't load your saved logins.
        </InlineNotice>
      ) : !logins.data.passwordManager ? (
        /*
         * Off for one of two reasons, and the list alone can't tell them apart: an OpenBot with no
         * computers for Bots answers an empty list with the password manager off too. Which one it
         * is waits for the deployment's answer, so the wrong reason is never on screen.
         */
        noComputers === undefined ? null : noComputers ? (
          <PageEmpty
            icon={IconDeviceDesktopOff}
            title="Saved logins aren't available"
          >
            Saved logins need a computer for Bots, and this Supabots has none.
            An admin can set computers up.
          </PageEmpty>
        ) : (
          <PageEmpty icon={IconLockOff} title="Saved logins are off">
            An admin turned them off. Your logins are kept but won't be offered.
          </PageEmpty>
        )
      ) : logins.data.logins.length === 0 ? (
        <PageEmpty icon={IconKey} title="No saved logins yet">
          Choose Save to Vault when you sign a Bot in to a website.
        </PageEmpty>
      ) : (
        <PageRows>
          {logins.data.logins.map((login, index) => (
            <div key={login.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconKey />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{login.origin}</ItemTitle>
                  <ItemDescription className="tabular-nums">
                    {login.username}
                    {login.lastUsedAt
                      ? ` · last used ${DAY.format(new Date(login.lastUsedAt))}`
                      : " · never used"}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    aria-label={`Delete login for ${login.origin}`}
                    className="text-muted-foreground hover:text-destructive"
                    size="icon-sm"
                    variant="ghost"
                    disabled={remove.isPending}
                    onClick={async () => {
                      const yes = await confirm({
                        title: `Delete the login for ${login.origin}?`,
                        description: `${login.username} is removed from your Vault. You can save it again the next time you sign a Bot in.`,
                        confirmLabel: "Delete login",
                        tone: "destructive",
                      });
                      if (yes) remove.mutate(login.id);
                    }}
                  >
                    <IconTrash />
                  </Button>
                </ItemActions>
              </Item>
            </div>
          ))}
        </PageRows>
      )}
      {remove.error ? (
        <InlineNotice className="mt-3">{remove.error.message}</InlineNotice>
      ) : null}
    </>
  );
}
