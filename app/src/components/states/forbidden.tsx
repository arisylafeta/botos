import { IconLock } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { GlassButton } from "@/components/liquid-glass";
import { appConfig } from "@/lib/generated/application-config";
import { type StateLayout, StatePage } from "./state-page";
import { useThemeKey } from "./use-theme-key";

/** A page the person may not open: an admin's page for a member, a Bot that is not shared with them. */
export function Forbidden({
  children,
  layout,
}: {
  /** Why, when the server said. Otherwise the plain default. */
  children?: React.ReactNode;
  layout?: StateLayout;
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
      icon={IconLock}
      layout={layout}
      title="You can't open this page"
    >
      {children ?? "Only an admin can open it. Ask an admin if you need it."}
    </StatePage>
  );
}
