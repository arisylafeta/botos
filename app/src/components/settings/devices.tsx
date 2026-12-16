import { IconDeviceMobile, IconDevices, IconSend } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Pill, type PillTone, useConfirm } from "@/components/liquid";
import { QuietRow } from "@/components/settings/quiet-row";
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
import {
  deliveryQueryOptions,
  type Reachability,
  removePushDeviceMutationOptions,
} from "@/lib/delivery";
import { queryClient } from "@/query-client";

const PLATFORM: Record<"ios" | "android", string> = {
  ios: "iOS",
  android: "Android",
};

type Delivery = Reachability["deliveries"][number];

/** Each channel as the switches under "Where updates go" name it. */
const CHANNEL: Record<Delivery["transport"], string> = {
  push: "Push",
  slack: "Slack",
  teams: "Microsoft Teams",
  sms: "SMS",
};

/**
 * What a delivery was about, as the kind of update it was routed under in "Where updates go", so a
 * row can be matched to the switch that let it through: a Bot's reply goes out as Progress, an
 * approval as a Decision, and a check-in ping as Something needs you.
 */
const KIND: Record<Delivery["kind"], string> = {
  reply: "Progress",
  approval: "Decision",
  question: "Question",
  attention: "Something needs you",
};

/**
 * Where a delivery got to. `accepted` is the provider taking it without saying yet that it arrived,
 * and `unknown` is a send that may or may not have gone; the error under the row says which.
 */
const STATE: Record<Delivery["state"], string> = {
  queued: "Waiting to send",
  running: "Sending",
  accepted: "Sending",
  sent: "Sent",
  delivered: "Delivered",
  failed: "Failed",
  unknown: "Not confirmed",
  opted_out: "Not sent",
};

const STATE_TONE: Record<Delivery["state"], PillTone> = {
  queued: "neutral",
  running: "neutral",
  accepted: "neutral",
  sent: "neutral",
  delivered: "success",
  failed: "danger",
  unknown: "warning",
  opted_out: "neutral",
};

/** A day and a time, short: "Dec 16, 9:12 AM" in the reader's own locale. */
const WHEN = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** The phones that receive push notifications for every one of the person's Bots. */
export function NativeDevices() {
  const reach = useQuery(deliveryQueryOptions());
  const remove = useMutation(removePushDeviceMutationOptions(queryClient));
  const { confirm, dialog } = useConfirm();
  return (
    <PageSection
      // With nothing listed the row below says this itself.
      description={
        reach.data?.devices.length
          ? "Sign in to the OpenBot app on another phone and turn on notifications to add it."
          : undefined
      }
      title="Your devices"
    >
      {reach.error ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => void reach.refetch()}
          retrying={reach.isRefetching}
        >
          Couldn't load your devices.
        </InlineNotice>
      ) : null}
      {remove.error ? (
        <InlineNotice className="mt-3">{remove.error.message}</InlineNotice>
      ) : null}
      {dialog}
      {reach.isPending ? (
        <LoadingRows label="Loading your devices" rows={1} />
      ) : !reach.data ? null : reach.data.devices.length === 0 ? (
        <PageRows>
          <QuietRow icon={IconDevices} title="No devices yet">
            Sign in to the OpenBot app on your phone and turn on notifications
            to add it here.
          </QuietRow>
        </PageRows>
      ) : (
        <PageRows>
          {reach.data.devices.map((device, index) => (
            <Fragment key={device.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconDeviceMobile />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{PLATFORM[device.platform]}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button
                    disabled={remove.isPending}
                    onClick={async () => {
                      const yes = await confirm({
                        title: `Remove this ${PLATFORM[device.platform]} device?`,
                        description:
                          "It stops receiving notifications. Turn them on again in the OpenBot app to add it back.",
                        confirmLabel: "Remove device",
                        tone: "destructive",
                      });
                      if (yes) remove.mutate(device.id);
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    Remove
                  </Button>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** What was sent to the person outside the web app, most recent first, with any failure. */
export function RecentDeliveries() {
  const reach = useQuery(deliveryQueryOptions());
  return (
    <PageSection title="Recent deliveries">
      {/* The devices section above already says the read failed, with the way to retry it. */}
      {reach.isPending ? (
        <LoadingRows label="Loading recent deliveries" rows={1} />
      ) : !reach.data ? null : reach.data.deliveries.length === 0 ? (
        <PageRows>
          <QuietRow icon={IconSend} title="No deliveries yet">
            Updates sent to your phone, Slack or Teams show up here.
          </QuietRow>
        </PageRows>
      ) : (
        <PageRows>
          {reach.data.deliveries.map((delivery, index) => (
            <Fragment key={delivery.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconSend />
                </ItemMedia>
                <ItemContent>
                  {/*
                   * The state on the title's line, as Setup's rows have it, so the lines under it
                   * have the row's whole width on a phone.
                   */}
                  <div className="flex items-start justify-between gap-3">
                    <ItemTitle>{KIND[delivery.kind]}</ItemTitle>
                    <Pill dot tone={STATE_TONE[delivery.state]}>
                      {STATE[delivery.state]}
                    </Pill>
                  </div>
                  <ItemDescription>
                    {CHANNEL[delivery.transport]} ·{" "}
                    <time
                      className="tabular-nums"
                      dateTime={delivery.createdAt}
                    >
                      {WHEN.format(new Date(delivery.createdAt))}
                    </time>
                  </ItemDescription>
                  {/* Why it failed, in the row's own quiet voice: the pill already says that it did. */}
                  {delivery.error ? (
                    <ItemDescription className="line-clamp-none">
                      {delivery.error}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}
