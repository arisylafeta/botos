import { createFileRoute } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { NativeDevices, RecentDeliveries } from "@/components/settings/devices";
import { UpdateRoutingSection } from "@/components/settings/update-routing";
import { WebPushSection } from "@/components/settings/web-push";

export const Route = createFileRoute("/_authed/settings/notifications")({
  component: NotificationsPage,
});

/**
 * Settings v2.1 surface rules applied across notification sections:
 * flat nearly-opaque cards (no frosted blur), monochrome icons, tight row cadence,
 * and reduced section helper clutter.
 */
const NOTIFICATIONS_SHELL_CLASS = [
  "[&_section]:mt-5 md:[&_section]:mt-6",
  "[&_section>p:not([role=status])]:hidden",
  "[&_[data-slot=page-rows]]:mt-2",
  "[&_[data-slot=page-rows]]:bg-none",
  "[&_[data-slot=page-rows]]:bg-card/[0.97]",
  "[&_[data-slot=page-rows]]:backdrop-blur-none",
  "[&_[data-slot=page-rows]]:border",
  "[&_[data-slot=page-rows]]:border-border",
  "[&_[data-slot=page-rows]]:shadow-xs",
  "[&_[data-slot=item]]:min-h-10",
  "[&_[data-slot=item]]:py-2.5",
  "[&_[data-slot=item-media]]:size-5",
  "[&_[data-slot=item-media]]:bg-transparent",
  "[&_[data-slot=item-media]]:text-muted-foreground",
  "[&_[data-slot=item]:has([data-slot=item-media])+[data-slot=separator][data-orientation=horizontal]]:ml-11",
].join(" ");

/**
 * Where your Bots' updates reach you, for all of your Bots at once. Each Bot's own page says how
 * much. Whether they check in for you is under Routines, with the check-ins themselves.
 */
function NotificationsPage() {
  return (
    <PageShell
      className={NOTIFICATIONS_SHELL_CLASS}
      info="Choose where you receive updates when you’re away. Set each Bot’s update frequency on its page."
      title="Notifications"
    >
      <WebPushSection />
      <UpdateRoutingSection />
      <NativeDevices />
      <RecentDeliveries />
    </PageShell>
  );
}
