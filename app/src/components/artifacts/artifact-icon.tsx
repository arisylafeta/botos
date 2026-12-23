import {
  type ArtifactIconName,
  resolveArtifactIconName,
} from "@openbot/shared/artifact-icons";
import {
  IconBriefcase,
  IconBulb,
  IconCalculator,
  IconCalendar,
  IconChartBar,
  IconChartLine,
  IconChecklist,
  IconClock,
  IconCode,
  IconDatabase,
  IconFileText,
  IconLayoutDashboard,
  IconLayoutKanban,
  IconMail,
  IconMap,
  IconPhoto,
  IconSettings,
  IconShoppingCart,
  IconSparkles,
  IconTable,
  IconTerminal,
  IconUsers,
  IconWallet,
  IconWorld,
  type IconProps as TablerIconProps,
} from "@tabler/icons-react";
import type { ComponentType } from "react";
import type { ArtifactKind } from "@/lib/artifacts";

const ARTIFACT_ICON_COMPONENTS: Record<
  ArtifactIconName,
  ComponentType<TablerIconProps>
> = {
  code: IconCode,
  "layout-dashboard": IconLayoutDashboard,
  "chart-line": IconChartLine,
  "chart-bar": IconChartBar,
  table: IconTable,
  checklist: IconChecklist,
  calendar: IconCalendar,
  users: IconUsers,
  wallet: IconWallet,
  database: IconDatabase,
  "file-text": IconFileText,
  world: IconWorld,
  terminal: IconTerminal,
  clock: IconClock,
  mail: IconMail,
  briefcase: IconBriefcase,
  calculator: IconCalculator,
  kanban: IconLayoutKanban,
  map: IconMap,
  photo: IconPhoto,
  sparkles: IconSparkles,
  bulb: IconBulb,
  "shopping-cart": IconShoppingCart,
  settings: IconSettings,
};

export type ArtifactIconProps = {
  icon?: string | null;
  kind?: ArtifactKind;
  className?: string;
  stroke?: number;
};

/**
 * Renders a crisp flat Tabler icon for an artifact, always ignoring legacy emoji strings
 * or unknown names and falling back cleanly by `kind` (`widget` → `code`, `doc` → `file-text`, `sheet` → `table`).
 */
export function ArtifactIcon({
  icon,
  kind = "widget",
  className = "size-[15px] shrink-0",
  stroke = 1.75,
}: ArtifactIconProps) {
  const resolved = resolveArtifactIconName(icon, kind);
  const Icon = ARTIFACT_ICON_COMPONENTS[resolved];
  return (
    <Icon
      aria-hidden="true"
      className={className}
      data-artifact-icon={resolved}
      stroke={stroke}
    />
  );
}
