import { IconCompassOff } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "@/components/ui/button";
import { useDismissBootShell } from "@/lib/boot-shell";
import { appConfig } from "@/lib/generated/application-config";
import { cn } from "@/lib/utils";
import { type StateLayout, StatePage } from "./state-page";

/**
 * An address this build does not know, or a thing that is no longer there.
 *
 * `what` names the thing for a missing id ("This routine", "This Bot"); left out, it is the page.
 * The router's `notFoundComponent` passes nothing.
 */
export function NotFound({
  layout,
  what,
}: {
  layout?: StateLayout;
  what?: string;
}) {
  useDismissBootShell();
  return (
    <StatePage
      actions={
        // The primary button's look on a real link (`PrimaryButton asChild` would make it a button).
        <Link className={cn(buttonVariants(), "h-10 gap-2 px-5")} to="/">
          Go to {appConfig.brand.productName}
        </Link>
      }
      icon={IconCompassOff}
      layout={layout}
      title={what ? `${what} isn't here` : "This page doesn't exist"}
    >
      {what
        ? "It may have been deleted, or the link is wrong."
        : "The link may be old, or the address has a typo."}
    </StatePage>
  );
}
