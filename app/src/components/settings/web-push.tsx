import {
  IconBell,
  IconBellOff,
  IconDeviceMobile,
  IconSend,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { GlassSwitch } from "@/components/liquid";
import { QuietRow } from "@/components/settings/quiet-row";
import { InlineNotice } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { useNotificationPermission } from "@/lib/notifications/permission";
import {
  getExistingPushSubscription,
  isIosNonStandalone,
  isPushSupported,
  PUSH_CONFIG_QUERY_KEY,
  pushConfigQueryOptions,
  sendTestWebPush,
  subscribeToWebPush,
  unsubscribeFromWebPush,
} from "@/lib/notifications/push";
import { queryClient } from "@/query-client";

export function WebPushSection() {
  const config = useQuery(pushConfigQueryOptions());
  const permission = useNotificationPermission();
  const [supported] = useState(() => isPushSupported());
  const [iosNeedsInstall] = useState(() => isIosNonStandalone());
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!supported) {
      setSubscribed(false);
      return;
    }
    void getExistingPushSubscription().then((sub) => {
      if (!cancelled) setSubscribed(sub !== null);
    });
    return () => {
      cancelled = true;
    };
  }, [supported]);

  const toggle = useMutation({
    mutationFn: async (enable: boolean) => {
      setActionError(null);
      setTestNotice(null);
      if (enable) {
        if (!config.data?.publicKey) {
          throw new Error("Web push isn't configured on this server yet.");
        }
        await subscribeToWebPush(config.data.publicKey);
        return true;
      }
      await unsubscribeFromWebPush();
      return false;
    },
    onSuccess: (next) => {
      setSubscribed(next);
      void queryClient.invalidateQueries({ queryKey: PUSH_CONFIG_QUERY_KEY });
    },
    onError: (err) => {
      setActionError(
        err instanceof Error
          ? err.message
          : "Couldn't update push notifications.",
      );
    },
  });

  const testPush = useMutation({
    mutationFn: async () => {
      setActionError(null);
      setTestNotice(null);
      return sendTestWebPush();
    },
    onSuccess: (result) => {
      if (result.sent > 0) {
        setTestNotice(
          result.sent === 1
            ? "Test notification sent."
            : `Test notification sent to ${result.sent} devices.`,
        );
      } else if (result.pruned > 0) {
        setSubscribed(false);
        setTestNotice(
          "Your browser subscription expired and was removed. Turn push back on to resubscribe.",
        );
      } else {
        setTestNotice("No active push subscriptions received the test.");
      }
      void queryClient.invalidateQueries({ queryKey: PUSH_CONFIG_QUERY_KEY });
    },
    onError: (err) => {
      setActionError(
        err instanceof Error
          ? err.message
          : "Couldn't send a test notification.",
      );
    },
  });

  const isEnabled = subscribed === true;
  const serverReady = Boolean(config.data?.enabled && config.data.publicKey);

  return (
    <PageSection
      description="Receive Bot replies and input prompts even when Supabots isn't open."
      title="Push notifications on this device"
    >
      {config.error ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => void config.refetch()}
          retrying={config.isRefetching}
        >
          Couldn't load push notification settings.
        </InlineNotice>
      ) : null}
      {actionError ? (
        <InlineNotice className="mt-3">{actionError}</InlineNotice>
      ) : null}
      {testNotice ? (
        <p className="mt-3 text-muted-foreground text-sm" role="status">
          {testNotice}
        </p>
      ) : null}
      {config.isPending || subscribed === null ? (
        <LoadingRows label="Loading push notification settings" rows={1} />
      ) : iosNeedsInstall ? (
        <PageRows>
          <QuietRow icon={IconDeviceMobile} title="Add Supabots to Home Screen">
            On iPhone, add Supabots to your Home Screen first to enable push
            notifications.
          </QuietRow>
        </PageRows>
      ) : !supported ? (
        <PageRows>
          <QuietRow icon={IconBellOff} title="Not supported in this browser">
            This browser doesn't support web push notifications.
          </QuietRow>
        </PageRows>
      ) : !serverReady ? (
        <PageRows>
          <QuietRow icon={IconBellOff} title="Not configured on this server">
            Web push becomes available once VAPID keys are set where Supabots
            runs.
          </QuietRow>
        </PageRows>
      ) : (
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconBell />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {isEnabled ? "Enabled on this device" : "Browser push"}
              </ItemTitle>
              <ItemDescription>
                {permission === "denied"
                  ? "Blocked in your browser settings. Allow notifications for this site to turn them on."
                  : isEnabled
                    ? "Bot replies and requests for your input will appear as notifications with each Bot's avatar."
                    : "Turn on push notifications to hear from your Bots in the background."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <GlassSwitch
                aria-label="Push notifications on this device"
                checked={isEnabled}
                disabled={toggle.isPending || permission === "denied"}
                onCheckedChange={(checked) => toggle.mutate(checked)}
                size="sm"
              />
            </ItemActions>
            {isEnabled ? (
              <ItemFooter className="pl-11">
                <Button
                  disabled={testPush.isPending}
                  onClick={() => testPush.mutate()}
                  size="sm"
                  variant="secondary"
                >
                  <IconSend aria-hidden="true" />
                  {testPush.isPending ? "Sending…" : "Send test notification"}
                </Button>
              </ItemFooter>
            ) : null}
          </Item>
        </PageRows>
      )}
    </PageSection>
  );
}
