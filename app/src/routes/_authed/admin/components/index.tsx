import { IconLayoutGrid } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AdminComponentPreview } from "@/components/component-preview";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { Loading, ShimmerBar, ShimmerText } from "@/components/liquid";
import {
  InlineNotice,
  StatusPill,
  surface,
} from "@/components/manage/liquid-parts";
import { componentListQueryOptions } from "@/lib/components/queries";
import { cn } from "@/lib/utils";

/**
 * The gallery of compiled components. Governance for any one of them is its own page, because a
 * component carries per-Bot grants, per-function grants and an editable description — more than a
 * tile can hold.
 */
export const Route = createFileRoute("/_authed/admin/components/")({
  component: RouteComponent,
});

/**
 * The stage a preview is drawn on: the quiet tonal inset fill, so it follows the theme and the skin
 * and sits into the card without a second border. It replaced a pale multicolour artwork that
 * stayed pale in dark mode. The preview's own notice
 * ("This one is only drawn in a conversation.") is written for that pale artwork, so its colour is
 * set back to a token here.
 */
const PREVIEW_STAGE =
  "liquid-inset relative overflow-hidden rounded-[12px] [&_.text-slate-700]:text-muted-foreground";

/**
 * One tile's shape, for the shimmer and the loaded card alike, so nothing moves when they swap.
 * On a phone a tile is its name and what it does, with no stage (see `TILE_STAGE`).
 */
const TILE = "liquid-card flex flex-col gap-3 rounded-[16px] p-1 max-sm:pb-3";

/**
 * The stage inside a tile: a tonal inset with no ring, so it reads as set into the card rather than
 * as a second bordered box inside it.
 *
 * Not on a phone. A component lays out at the conversation's width and is scaled to fit, which on a
 * 350px tile is too small to read, and a component that is only drawn in a conversation left a
 * 220px tile saying so under every name. Its own page has the preview.
 */
const TILE_STAGE = "aspect-[16/10] max-sm:hidden";

function RouteComponent() {
  const components = useQuery(componentListQueryOptions());

  return (
    <PageShell
      description="Choose which components each Bot can display. Published components are available to all Bots by default. Changes and blocked requests appear in Activity."
      descriptionAsTooltip
      title="UI components"
    >
      {/*
       * Pending, error, empty, rows, in that order. Pending has to come first: the empty sentence
       * would otherwise stand there asserting there are no components for as long as the fetch takes.
       */}
      {components.isPending ? (
        <Loading
          className="mt-8 grid w-full grid-cols-1 gap-3 md:grid-cols-2"
          label="Loading components"
        >
          {[0, 1, 2, 3].map((tile) => (
            <div className={TILE} key={tile}>
              <div className="flex flex-col gap-1.5 px-3 pt-3">
                <ShimmerText h={12} w="45%" />
                <div className="flex min-h-8 flex-col">
                  <ShimmerText h={10} lineHeight={16} w="90%" />
                  <ShimmerText h={10} lineHeight={16} w="60%" />
                </div>
              </div>
              <ShimmerBar
                className="aspect-[16/10] max-sm:hidden"
                h="auto"
                radius={12}
              />
            </div>
          ))}
        </Loading>
      ) : components.error ? (
        <InlineNotice
          className="mt-8"
          onRetry={() => void components.refetch()}
          retrying={components.isRefetching}
          title="Couldn't load components"
        >
          Check your connection, then try again.
        </InlineNotice>
      ) : components.data?.length === 0 ? (
        <PageEmpty icon={IconLayoutGrid} title="No components yet">
          Components your Bots can use will show here.
        </PageEmpty>
      ) : (
        <div
          className={cn(
            surface.fadeIn,
            "mt-8 grid w-full grid-cols-1 gap-3 md:grid-cols-2",
          )}
        >
          {components.data?.map((component) => (
            /*
             * A real link, not a button, so a component can be opened in a new tab the way
             * anything else addressable can. Its name comes from the title and description below:
             * the preview is `aria-hidden`, so nothing inside it reaches the accessible name.
             *
             * The card is 16px with 4px of padding, so the 12px preview inside is concentric with
             * it and needs no border of its own.
             */
            <Link
              className={cn(TILE, surface.pressable, "text-left")}
              data-testid={`component-${component.name}`}
              key={component.name}
              params={{ name: component.name }}
              to="/admin/components/$name"
            >
              <div className="flex flex-col gap-1.5 px-3 pt-3">
                <div className="flex flex-row items-center justify-between gap-2">
                  <h2
                    className="truncate font-medium text-sm leading-5"
                    title={component.title}
                  >
                    {component.title}
                  </h2>
                  <StatusPill
                    dot
                    tone={component.published ? "success" : "neutral"}
                  >
                    {component.published ? "Published" : "Draft"}
                  </StatusPill>
                </div>
                <p className="line-clamp-2 min-h-8 text-pretty text-muted-foreground text-xs leading-4">
                  {component.draftDescription}
                </p>
              </div>
              {/* The preview fits itself to this box, on both axes (see `FittedPreview`). */}
              <div className={cn(PREVIEW_STAGE, TILE_STAGE)}>
                <div className="absolute inset-0">
                  <AdminComponentPreview
                    kind={component.kind}
                    name={component.name}
                  />
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </PageShell>
  );
}
