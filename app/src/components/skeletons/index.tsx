import { Fragment, type ReactNode } from "react";
import { PageRows, SurfaceCard } from "@/components/layout/page-parts";
import {
  Shimmer,
  ShimmerGroup,
  ShimmerText,
} from "@/components/liquid/shimmer";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

/*
 * Composable, zero-CLS skeletons. Each one is drawn from the real layout primitives (`PageRows`,
 * `Item`, `PageHeader` geometry, `ConversationView`) at a loaded screen's exact sizes, so nothing
 * moves when the data lands. Each wraps itself in ONE `ShimmerGroup` (one `role="status"`, one
 * spoken label, faded in after 150ms with its box reserved from the first frame). Pass `nested`
 * when composing one inside another group so the page never announces "Loading" twice.
 */

interface GroupProps {
  /** What is loading, read once: "Loading your Bots". */
  label?: string;
  className?: string;
  /** Skip the outer `ShimmerGroup` because a parent already announces the load. */
  nested?: boolean;
}

/** One group, unless the caller is already inside one. */
function Group({
  children,
  className,
  label,
  nested,
}: GroupProps & { children: ReactNode }) {
  if (nested) {
    return (
      <div aria-hidden="true" className={className}>
        {children}
      </div>
    );
  }
  return (
    <ShimmerGroup className={className} label={label}>
      {/* One hidden layer over every bar; `contents` so the group's own layout reaches them. */}
      <div aria-hidden="true" className="contents">
        {children}
      </div>
    </ShimmerGroup>
  );
}

/**
 * Title and description widths, as a share of the row. They differ from row to row the way real
 * names and sentences do, so the list never reads as a barcode.
 */
const ROW_WIDTHS = [
  { title: "40%", description: "62%" },
  { title: "32%", description: "54%" },
  { title: "46%", description: "68%" },
  { title: "36%", description: "58%" },
  { title: "43%", description: "50%" },
] as const;

// ── 1. Grouped list ────────────────────────────────────────────────────────────────────────────

export interface GroupedListSkeletonProps extends GroupProps {
  rows?: number;
  /** The loaded rows' leading mark: a 26px squircle `icon` badge, a 32px round `avatar`, or none. */
  media?: "avatar" | "icon" | "none";
  /** What sits at the row's trailing edge. */
  trailing?: "pill" | "button" | "switch" | "none";
  /**
   * Reserve a `SegmentedTabs` bar above the list: `true`/`"md"` is a page's 40px bar (28px above
   * the rows, as `PageColumn` spaces them); `"sm"` the 34px bar a section draws (12px above).
   */
  withTabs?: boolean | "sm" | "md";
  /** Reserve a `SearchField` (36px pill) above the list. */
  withSearch?: boolean;
}

function TrailingShimmer({
  kind,
}: {
  kind: GroupedListSkeletonProps["trailing"];
}) {
  if (!kind || kind === "none") return null;
  return (
    <ItemActions>
      {kind === "pill" ? <Shimmer h={22} round w={56} /> : null}
      {kind === "button" ? <Shimmer h={32} round w={72} /> : null}
      {kind === "switch" ? <Shimmer h={20} round w={36} /> : null}
    </ItemActions>
  );
}

/**
 * A card of rows that hasn't loaded: the real `PageRows`, `Item size="sm"` and `Separator`, with the
 * mark and the two lines of text at a loaded row's own sizes.
 */
export function GroupedListSkeleton({
  rows = 3,
  media = "icon",
  trailing = "none",
  withTabs = false,
  withSearch = false,
  label,
  className,
  nested = false,
}: GroupedListSkeletonProps) {
  return (
    <Group className={className} label={label} nested={nested}>
      {withSearch ? <Shimmer className="mb-3" h={36} round /> : null}
      {withTabs === "sm" ? (
        <Shimmer className="mb-3 max-w-full" h={34} round w={240} />
      ) : withTabs ? (
        <Shimmer className="mb-7 max-w-full" h={40} round w={240} />
      ) : null}
      <PageRows>
        {Array.from({ length: rows }, (_, index) => {
          const width = ROW_WIDTHS[index % ROW_WIDTHS.length] ?? ROW_WIDTHS[0];
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
            <Fragment key={index}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                {media === "none" ? null : (
                  <ItemMedia>
                    {media === "avatar" ? (
                      <Shimmer h={32} round w={32} />
                    ) : (
                      <Shimmer className="rounded-[7px]" h={26} w={26} />
                    )}
                  </ItemMedia>
                )}
                {/* A title line (18px) and a description line (15px), as a loaded row's are. */}
                <ItemContent className="min-w-0">
                  <ShimmerText h={10} lineHeight={18} w={width.title} />
                  <ShimmerText h={8} lineHeight={15} w={width.description} />
                </ItemContent>
                <TrailingShimmer kind={trailing} />
              </Item>
            </Fragment>
          );
        })}
      </PageRows>
    </Group>
  );
}

// ── 2. Card grid ───────────────────────────────────────────────────────────────────────────────

export interface CardGridSkeletonProps extends GroupProps {
  cols?: 2 | 3 | 4;
  count?: number;
  variant?: "preview" | "stat" | "compact";
}

const GRID_COLS: Record<2 | 3 | 4, string> = {
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-2 lg:grid-cols-3",
  4: "sm:grid-cols-2 lg:grid-cols-4",
};

/** A responsive grid of cards, each at a loaded card's height. */
export function CardGridSkeleton({
  cols = 3,
  count = 6,
  variant = "preview",
  label,
  className,
  nested = false,
}: CardGridSkeletonProps) {
  return (
    <Group
      className={cn("grid grid-cols-1 gap-3", GRID_COLS[cols], className)}
      label={label}
      nested={nested}
    >
      {Array.from({ length: count }, (_, index) => {
        const width = ROW_WIDTHS[index % ROW_WIDTHS.length] ?? ROW_WIDTHS[0];
        return (
          <div
            className={cn(
              "liquid-card rounded-card",
              variant === "compact"
                ? "flex items-center gap-3 p-3"
                : "flex flex-col gap-2 p-4",
            )}
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
            key={index}
          >
            {variant === "preview" ? (
              <>
                <Shimmer className="mb-1" h={96} radius={10} />
                <ShimmerText h={11} lineHeight={20} w={width.title} />
                <ShimmerText h={9} lineHeight={16} w={width.description} />
              </>
            ) : null}
            {variant === "stat" ? (
              <>
                <ShimmerText h={9} lineHeight={16} w="45%" />
                <ShimmerText h={20} lineHeight={32} w="35%" />
              </>
            ) : null}
            {variant === "compact" ? (
              <>
                <Shimmer className="rounded-[7px]" h={32} w={32} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <ShimmerText h={10} lineHeight={18} w="60%" />
                  <ShimmerText h={8} lineHeight={15} w="80%" />
                </div>
              </>
            ) : null}
          </div>
        );
      })}
    </Group>
  );
}

// ── 3. Table ───────────────────────────────────────────────────────────────────────────────────

export interface TableSkeletonProps extends GroupProps {
  columns?: number;
  rows?: number;
  /** Lines of text in each cell, as the loaded rows have them. */
  lines?: 1 | 2;
}

const COLUMN_WIDTHS = [120, 88, 148, 72, 104, 136] as const;

/**
 * A table before its first page: the card, a 36px header strip (hidden on a phone) and evenly
 * spaced rows; under 640px each row stacks into two lines, as loaded rows do.
 */
export function TableSkeleton({
  columns = 4,
  rows = 6,
  lines = 1,
  label,
  className,
  nested = false,
}: TableSkeletonProps) {
  const template = {
    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
  };
  return (
    <Group
      className={cn(
        "liquid-card rounded-card flex min-h-0 flex-col overflow-hidden",
        className,
      )}
      label={label}
      nested={nested}
    >
      <div
        className="grid h-9 shrink-0 items-center gap-x-6 px-4 shadow-[inset_0_-1px_0_var(--glass-hairline)] max-sm:hidden"
        style={template}
      >
        {Array.from({ length: columns }, (_, col) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
          <Shimmer h={8} key={col} w={32 + ((col * 12) % 28)} />
        ))}
      </div>
      {Array.from({ length: rows }, (_, row) => (
        <div
          className={cn(
            "shrink-0 px-4 py-3 sm:py-2.5",
            // The header strip draws the first rule; each row after draws its own.
            row > 0 && "shadow-[inset_0_1px_0_var(--glass-hairline)]",
          )}
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
          key={row}
        >
          <div
            className="grid items-center gap-x-6 max-sm:hidden"
            style={template}
          >
            {Array.from({ length: columns }, (_, col) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
              <div className="flex min-w-0 flex-col" key={col}>
                <ShimmerText
                  h={10}
                  lineHeight={lines === 2 ? 18 : 20}
                  w={
                    COLUMN_WIDTHS[(row + col) % COLUMN_WIDTHS.length] ??
                    COLUMN_WIDTHS[0]
                  }
                />
                {lines === 2 ? (
                  <ShimmerText
                    h={8}
                    lineHeight={15}
                    w={
                      (COLUMN_WIDTHS[(row + col + 2) % COLUMN_WIDTHS.length] ??
                        COLUMN_WIDTHS[0]) * 0.7
                    }
                  />
                ) : null}
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-1 sm:hidden">
            <ShimmerText h={10} lineHeight={18} w="62%" />
            <ShimmerText h={8} lineHeight={15} w="40%" />
          </div>
        </div>
      ))}
    </Group>
  );
}

// ── 4. Page header ─────────────────────────────────────────────────────────────────────────────

export interface PageHeaderSkeletonProps extends GroupProps {
  /** Reserve the one-line description under the title. */
  description?: boolean;
  /** Reserve the title row's pill action. */
  action?: boolean;
}

/** `PageHeader`'s geometry: a 36px title row (28px line), an optional pill, a 19px description. */
export function PageHeaderSkeleton({
  description = true,
  action = false,
  label,
  className,
  nested = false,
}: PageHeaderSkeletonProps) {
  return (
    <Group className={className} label={label} nested={nested}>
      <header className="flex flex-col" data-slot="page-header">
        <div className="flex min-h-9 flex-row items-center justify-between gap-4">
          <ShimmerText h={18} lineHeight={28} w={180} />
          {action ? <Shimmer h={32} round w={96} /> : null}
        </div>
        {description ? (
          <ShimmerText className="mt-2.5" h={10} lineHeight={19} w="58%" />
        ) : null}
      </header>
    </Group>
  );
}

// ── 5. Bot card ────────────────────────────────────────────────────────────────────────────────

export interface BotCardSkeletonProps extends GroupProps {
  /** `roster`: dense rows in a card. `profile`: the hero card and the settings rows under it. */
  variant?: "roster" | "profile";
  /** Rows for `roster`, or settings rows under the hero for `profile`. */
  rows?: number;
  /**
   * `56`: the profile page's hero card (avatar beside the name) and its settings rows. `72`: the
   * side panel beside a conversation (centred identity, two actions, an about card).
   */
  avatarSize?: 56 | 72;
}

export function BotCardSkeleton({
  variant = "roster",
  rows,
  avatarSize = 56,
  label,
  className,
  nested = false,
}: BotCardSkeletonProps) {
  if (variant === "roster") {
    const count = rows ?? 4;
    return (
      <Group
        className={className}
        label={label ?? "Loading your Bots"}
        nested={nested}
      >
        <PageRows>
          {Array.from({ length: count }, (_, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
            <Fragment key={index}>
              {index > 0 ? <Separator /> : null}
              <div className="flex min-h-[52px] items-center gap-3 px-3 py-2.5">
                <Shimmer h={32} round w={32} />
                <div className="flex min-w-0 flex-col gap-2">
                  <Shimmer h={12} w={index % 2 ? 72 : 96} />
                  <Shimmer className="max-w-full" h={10} w={160} />
                </div>
              </div>
            </Fragment>
          ))}
        </PageRows>
      </Group>
    );
  }

  if (avatarSize === 72) {
    // The side panel beside a conversation (`AgentProfile`): centred identity, two actions, about.
    return (
      <Group
        className={cn("flex flex-col gap-5", className)}
        label={label ?? "Loading this Bot"}
        nested={nested}
      >
        <div className="flex flex-col items-center gap-3">
          <Shimmer h={72} round w={72} />
          <div className="flex w-full flex-col items-center gap-1">
            <Shimmer h={20} w={168} />
            <Shimmer h={12} w={112} />
          </div>
          <Shimmer h={20} round w={64} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Shimmer h={44} />
          <Shimmer h={44} />
        </div>
        <SurfaceCard className="grid gap-2 p-4">
          <Shimmer h={10} w={76} />
          <div className="flex flex-col gap-1">
            <ShimmerText h={11} lineHeight={22} w="94%" />
            <ShimmerText h={11} lineHeight={22} w="86%" />
            <ShimmerText h={11} lineHeight={22} w="62%" />
          </div>
        </SurfaceCard>
        {rows ? <GroupedListSkeleton nested rows={rows} /> : null}
      </Group>
    );
  }

  // The profile page: a 22px hero card (56px avatar beside the name), then its first card of rows.
  return (
    <Group
      className={className}
      label={label ?? "Loading this Bot"}
      nested={nested}
    >
      <div className="liquid-card flex items-center gap-4 rounded-[22px] p-4 sm:p-5">
        <Shimmer h={56} round w={56} />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Shimmer h={14} w={168} />
          <Shimmer className="max-w-[70%]" h={11} w={320} />
        </div>
      </div>
      <div className="mt-12">
        <Shimmer h={14} w={72} />
      </div>
      <GroupedListSkeleton className="mt-3" nested rows={rows ?? 3} />
    </Group>
  );
}

// ── 6. Form ────────────────────────────────────────────────────────────────────────────────────

export interface FormSkeletonProps extends GroupProps {
  /** Each field: a one-line `input` (36px) or a `textarea` (96px). */
  fields?: ReadonlyArray<"input" | "textarea">;
  /** Reserve the pill buttons under the form. */
  actions?: number;
}

export function FormSkeleton({
  fields = ["input", "input", "textarea"],
  actions = 2,
  label,
  className,
  nested = false,
}: FormSkeletonProps) {
  return (
    <Group
      className={cn("flex flex-col gap-5", className)}
      label={label}
      nested={nested}
    >
      {fields.map((field, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
        <div className="flex flex-col gap-2" key={index}>
          <ShimmerText h={9} lineHeight={16} w={64 + ((index * 24) % 56)} />
          <Shimmer
            className={field === "textarea" ? "rounded-[12px]" : undefined}
            h={field === "textarea" ? 96 : 36}
            round={field === "input"}
          />
        </div>
      ))}
      {actions > 0 ? (
        <div className="flex justify-end gap-2">
          {Array.from({ length: actions }, (_, index) => (
            <Shimmer
              h={36}
              // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
              key={index}
              round
              w={index === actions - 1 ? 96 : 80}
            />
          ))}
        </div>
      ) : null}
    </Group>
  );
}

// ── 7. Transcript ──────────────────────────────────────────────────────────────────────────────

export { TranscriptSkeleton, type TranscriptSkeletonProps } from "./transcript";
