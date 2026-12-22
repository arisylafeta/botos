import { useNavigate } from "@tanstack/react-router";
import { SegmentedTabs } from "@/components/liquid";

const TABS = [
  { value: "boundaries", label: "Boundaries" },
  { value: "permissions", label: "Permissions" },
] as const;

export function BoundariesPermissionsTabs({
  active,
}: {
  active: "boundaries" | "permissions";
}) {
  const navigate = useNavigate();
  return (
    <SegmentedTabs
      aria-label="Boundaries and Permissions"
      onValueChange={(value) => {
        if (value === "boundaries") {
          void navigate({ to: "/settings/boundaries" });
        } else {
          void navigate({ to: "/settings/permissions" });
        }
      }}
      options={TABS}
      size="sm"
      value={active}
    />
  );
}
