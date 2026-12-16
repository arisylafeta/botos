import { IconCompassOff } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { GlassButton } from "@/components/liquid-glass";
import { appConfig } from "@/lib/generated/application-config";
import { type StateLayout, StatePage } from "./state-page";
import { useThemeKey } from "./use-theme-key";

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
  const theme = useThemeKey();
  return (
    <StatePage
      actions={
        <GlassButton
          asChild
          className="bg-primary text-primary-foreground"
          key={theme}
          material="tinted"
        >
          <Link to="/">Go to {appConfig.brand.productName}</Link>
        </GlassButton>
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
