import type { ListedRecorderConnection } from "@openbot/shared/recorder-api";
import { IconBrowser } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { QuietRow } from "@/components/settings/quiet-row";
import { InlineNotice } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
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
import { revokeRecorderConnectionMutationOptions } from "@/lib/recorder/mutations";
import { recorderConnectionsQueryOptions } from "@/lib/recorder/queries";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

/** When a browser connected, to the minute: two copies with the same name (two Chrome profiles) stay told apart. */
const connectedAt = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/** The browsers signed in to this OpenBot as you, each with a Disconnect that revokes its sign-in. The row of the copy
 * in this browser (`thisInstallId`, from This browser) says so. */
export function ConnectedBrowsers({
  thisInstallId,
}: {
  thisInstallId?: string;
} = {}) {
  const connections = useQuery(
    recorderConnectionsQueryOptions({ listed: true }),
  );
  return (
    <PageSection title="Connected browsers">
      {connections.isPending ? (
        <LoadingRows
          className="liquid-fade-in [animation-delay:150ms]"
          label="Loading your connected browsers"
          rows={2}
        />
      ) : connections.error ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => void connections.refetch()}
          retrying={connections.isFetching}
        >
          Couldn't load your connected browsers.
        </InlineNotice>
      ) : connections.data.connections.length === 0 ? (
        // One quiet row, as Notifications' empty sections are: a second boxed empty state under
        // the Recorder's own row would make the page read as unfinished.
        <PageRows>
          <QuietRow icon={IconBrowser} title="No browsers connected yet">
            A browser shows up here once you install the Supabots Recorder in it
            and connect it.
          </QuietRow>
        </PageRows>
      ) : (
        <PageRows>
          {connections.data.connections.map((connection, index) => (
            <Fragment key={connection.id}>
              {index > 0 ? <Separator /> : null}
              <ConnectedBrowserRow
                connection={connection}
                here={
                  thisInstallId !== undefined &&
                  connection.installId === thisInstallId
                }
              />
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/**
 * One connected browser, with its own Disconnect: asked first in a dialog, because it signs that browser's Recorder out
 * and stops a recording running there, and pending for this row alone, so disconnecting one browser leaves every other
 * row's button as it was. A refusal is said in the dialog, where the person asked.
 */
function ConnectedBrowserRow({
  connection,
  here,
}: {
  connection: ListedRecorderConnection;
  /** The copy of the Recorder in the browser this page is open in. */
  here: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const revoke = useMutation(
    revokeRecorderConnectionMutationOptions(queryClient),
  );
  const name = here ? `${connection.label} · This browser` : connection.label;
  // The browser the dialog is about, by the name the row shows: "this browser" only for the copy in the browser this page
  // is open in, which every row's dialog used to say.
  const which = here
    ? "this browser"
    : connection.via === "openbot-browser"
      ? "your Supabots browser"
      : connection.label;
  return (
    <>
      <Item size="sm">
        <ItemMedia variant="icon">
          <IconBrowser stroke={1.75} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{name}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {connection.via === "openbot-browser"
              ? "Your Supabots browser, connected "
              : "Connected "}
            {connectedAt.format(new Date(connection.createdAt))}
            {connection.via === "desktop"
              ? " from Supabots Desktop"
              : connection.via === "web"
                ? " from Supabots"
                : ""}
            ,{" "}
            {/* A recording streams to the gateway, not to Supabots, so its last use lags: it says so instead. */}
            {connection.recording
              ? "recording now"
              : connection.lastUsedAt
                ? `last used ${relativeTime(connection.lastUsedAt)}`
                : "never used"}
          </ItemDescription>
        </ItemContent>
        {/* On a phone the button takes its own line, under the text and lined up with it. */}
        <ItemActions className="max-sm:basis-full max-sm:pl-11">
          <Button
            aria-label={`Disconnect ${name}`}
            className="text-destructive hover:bg-destructive/10 hover:text-destructive active:bg-destructive/15"
            size="sm"
            variant="ghost"
            disabled={revoke.isPending}
            onClick={() => {
              revoke.reset();
              setAsking(true);
            }}
          >
            {revoke.isPending ? "Disconnecting…" : "Disconnect"}
          </Button>
        </ItemActions>
      </Item>
      <Dialog onOpenChange={setAsking} open={asking}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect {connection.label}?</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4 text-sm">
            <p>
              Supabots signs the Recorder in {which} out. It records nothing for
              you until you connect it again, and a recording running there
              stops.
            </p>
            {revoke.error ? (
              <p className="mt-3 text-destructive" role="alert">
                {revoke.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button onClick={() => setAsking(false)} variant="outline">
              Cancel
            </Button>
            {/* Red, as every destructive answer is (`useConfirm`'s `destructive` tone). */}
            <Button
              className="liquid-button-danger text-white"
              disabled={revoke.isPending}
              onClick={() =>
                revoke.mutate(connection.id, {
                  onSuccess: () => setAsking(false),
                })
              }
            >
              {revoke.isPending ? "Disconnecting…" : "Disconnect"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
