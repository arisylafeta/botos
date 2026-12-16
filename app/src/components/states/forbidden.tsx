import { IconLock } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { buttonVariants } from "@/components/ui/button";
import { appConfig } from "@/lib/generated/application-config";
import { cn } from "@/lib/utils";
import { type StateLayout, StatePage } from "./state-page";

/** A page the person may not open: an admin's page for a member, a Bot that is not shared with them. */
export function Forbidden({
  children,
  layout,
}: {
  /** Why, when the server said. Otherwise the plain default. */
  children?: React.ReactNode;
  layout?: StateLayout;
}) {
  return (
    <StatePage
      actions={
        // The primary button's look on a real link (`PrimaryButton asChild` would make it a button).
        <Link className={cn(buttonVariants(), "h-10 gap-2 px-5")} to="/">
          Go to {appConfig.brand.productName}
        </Link>
      }
      icon={IconLock}
      layout={layout}
      title="You can't open this page"
    >
      {children ?? "Only an admin can open it. Ask an admin if you need it."}
    </StatePage>
  );
}
