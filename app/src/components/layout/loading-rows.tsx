import { GroupedListSkeleton } from "@/components/skeletons";

/**
 * The shape of a list that hasn't loaded yet: the same card of rows it will be. Now a thin alias
 * of `GroupedListSkeleton` (components/skeletons) so the app has one list skeleton.
 */
export function LoadingRows({
  label,
  rows = 3,
  media = "icon",
  className,
}: {
  /** What is loading, read once: "Loading your Bots". */
  label: string;
  rows?: number;
  /** The leading mark the loaded rows have: a 26px icon badge, or a 32px round avatar. */
  media?: "icon" | "avatar" | "none";
  className?: string;
}) {
  return (
    <GroupedListSkeleton
      className={className}
      label={label}
      media={media}
      rows={rows}
    />
  );
}
