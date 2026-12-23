import { IconCheck } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useConnectInNewTab } from "@/components/plugins/connect-in-new-tab";
import { AppMark } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import { type CardPlace, useCarryOn } from "@/lib/copilot/carry-on";
import {
  connectionsQueryOptions,
  personalConnections,
} from "@/lib/plugins/queries";
import { queryClient } from "@/query-client";

/**
 * The app a Bot needed, offered where the person is reading, instead of the name of a screen.
 *
 * A NEW TAB RATHER THAN THIS ONE, and that is the whole shape of this card. A consent screen is the
 * vendor's own page and the trip to it is a full navigation, so sending this tab would take the
 * person out of the conversation they are in the middle of and land them, several redirects later,
 * on the connected-accounts page with their question somewhere behind them. The flow finishes over
 * there; this tab stays where it was and watches for the connection to appear.
 *
 * WATCHING, NOT TRUSTING. The return trip proves nothing — it is an ordinary redirect in a tab this
 * one cannot read — so nothing here treats "they came back" as "it worked". The card polls this
 * person's own connections while it waits and only says connected when the server lists one.
 *
 * NOW THE FALLBACK RATHER THAN THE CARD. A refusal names the Bot it came from and `AppAccessCard`
 * draws it from the app's live state for this person on that Bot. This one is drawn only where no
 * Bot can be named — a refusal written before refusals carried one, on a surface that declared none
 * — and it can only offer Connect, which is all such a refusal ever meant.
 *
 * Once connected it carries the conversation on, as `AppAccessCard` does: see `useCarryOn`.
 */
export function ConnectAppCard({
  serverId,
  title,
  message,
  place,
}: {
  serverId: string;
  title: string;
  message: string;
  place?: CardPlace | undefined;
}) {
  const {
    open: openTab,
    waiting,
    stopWaiting,
    needsKey,
    blockedUrl,
    pending,
    error,
    consentStep,
  } = useConnectInNewTab({ popup: true });
  const connections = useQuery({
    ...connectionsQueryOptions(),
    // Only while a consent is open in the other tab; otherwise this is an ordinary cached read.
    refetchInterval: waiting ? 2_000 : false,
  });
  /*
   * A ROW IS NOT ACCESS, which is the whole reason `revoked` is read here. Withdrawing somebody's
   * access leaves their row in place pointing at a revoked credential, so a card drawn over the
   * "your access was withdrawn" refusal would have said the app was connected and taken away the
   * button that is the only way to get it back.
   */
  const connected = personalConnections(
    connections.data?.connections ?? [],
  ).some((row) => row.serverId === serverId && row.revoked !== true);
  // Every card drawn here is a refusal, so the app was blocked when the Bot asked.
  const { carried, offer } = useCarryOn({
    place,
    ready: connections.data ? connected : null,
    blockedWhenAsked: true,
    app: title,
  });

  /*
   * The grants a Bot holds are read per conversation, so the turn that follows has to be asked
   * against a store that knows about the new account. Invalidated once, on the edge.
   */
  const was = useRef(connected);
  useEffect(() => {
    if (connected && !was.current) {
      stopWaiting();
      void queryClient.invalidateQueries();
    }
    was.current = connected;
  }, [connected, stopWaiting]);

  const open = () => openTab(serverId);

  if (connected && !offer) {
    return (
      <div
        className="my-0.5 flex min-w-0 items-center gap-1.5 py-1 text-[12.5px] leading-5"
        data-connect-app={serverId}
      >
        <IconCheck
          aria-hidden="true"
          className="size-3.5 shrink-0 text-success"
          stroke={2.25}
        />
        <span className="inline-flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-[4px] text-muted-foreground [&>img]:size-3.5 [&>span]:text-[10px] [&>svg]:size-3.5">
          <AppMark appKey={serverId} name={title} />
        </span>
        <p
          className="min-w-0 truncate font-medium text-foreground/85"
          role="status"
        >
          {carried
            ? `${title} is connected.`
            : `${title} is connected. Ask again and the Bot can use it.`}
        </p>
        {consentStep}
      </div>
    );
  }

  return (
    <div
      className="liquid-card my-1 flex w-full max-w-xl flex-col gap-2 rounded-card px-3.5 py-2.5"
      data-connect-app={serverId}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="liquid-inset flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-[7px] text-muted-foreground [&>img]:size-4 [&>span]:text-xs [&>svg]:size-4">
            <AppMark appKey={serverId} name={title} />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="truncate font-medium text-foreground text-sm leading-tight">
              Connect {title}
            </p>
            <p className="text-muted-foreground text-xs leading-snug">
              {message}
            </p>
          </div>
        </div>
        {connected && offer ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <p className="text-muted-foreground text-xs" role="status">
              {`${title} is connected.`}
            </p>
            <Button onClick={offer} size="sm">
              Continue
            </Button>
          </div>
        ) : !needsKey ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            {waiting ? (
              <p className="text-muted-foreground text-xs" role="status">
                Finish in the tab that opened, then come back here.
              </p>
            ) : null}
            {/* The heading above already names the app; the button says what pressing it does. */}
            <Button disabled={pending} onClick={open} size="sm">
              {waiting ? `Waiting for ${title}…` : "Connect"}
            </Button>
          </div>
        ) : null}
      </div>
      {needsKey ? (
        <p className="text-muted-foreground text-xs" role="status">
          {title} needs a key from you.{" "}
          <Link
            className="text-foreground underline underline-offset-2"
            params={{ key: serverId }}
            to="/connections/$key"
          >
            Enter it on {title}'s page
          </Link>
          , then ask again.
        </p>
      ) : null}
      {blockedUrl ? (
        <p className="text-muted-foreground text-xs" role="status">
          This browser blocked the tab.{" "}
          <a
            className="text-foreground underline underline-offset-2"
            href={blockedUrl}
            rel="noreferrer"
            target="_blank"
          >
            Open {title}'s sign-in
          </a>
          .
        </p>
      ) : null}
      {error ? (
        <p className="break-words text-destructive text-xs" role="status">
          {error}
        </p>
      ) : null}
      {consentStep}
    </div>
  );
}
