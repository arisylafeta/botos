import { IconLayoutGrid } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ComponentPreview } from "@/components/component-preview";
import { PageEmpty, PageShell } from "@/components/layout/page-shell";
import { Loading, ShimmerBar, ShimmerText } from "@/components/liquid";
import { SettingsItemBackground } from "@/components/settings/background";
import { InlineNotice } from "@/components/states";
import { componentListQueryOptions } from "@/lib/components/queries";
import { galleryComponent } from "@/lib/copilot/gallery-registry";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";

/**
 * What a Bot can draw, for the person it draws for.
 *
 * The same gallery an administrator governs, with none of the governing. Published components only:
 * an unpublished one is not something any Bot can put on screen, so listing it here would describe a
 * capability nobody has.
 *
 * Each card says what the component shows in the person's words, its `summary`. Not the published
 * description: that is written for the model, names other tools and says "deployment", and was shown
 * here until a person on the personal edition read "Show what this deployment has actually been
 * doing" under Activity report. A playground component has no words but the ones its admin
 * published, so it keeps those.
 */
export const Route = createFileRoute("/_authed/settings/components-gallery/")({
  component: RouteComponent,
});

/**
 * The intro and the empty state, by edition. The team edition has an admin who publishes components
 * and decides which Bot uses which. In the personal edition every component is published when
 * OpenBot starts and every Bot can use all of them, so there is nothing to say an admin does.
 */
const WORDS = {
  team: {
    intro:
      "Browse components that Bots can display in conversations. An admin controls which components each Bot can use.",
    emptyTitle: "Nothing published yet",
    empty: "When an admin publishes a component, it will show up here.",
  },
  personal: {
    intro:
      "Browse the components your Bots can show in conversations. Every Bot can use all of them.",
    emptyTitle: "No components yet",
    empty:
      "Components show up here once Supabots has loaded them. Check back in a moment if this stays empty.",
  },
} as const;

function RouteComponent() {
  const components = useQuery(componentListQueryOptions());
  // Until the edition is known, the team edition's words, as everywhere else that reads it.
  const edition =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition ?? "team";
  const words = WORDS[edition];
  const published = components.data?.filter((component) => component.published);

  return (
    <PageShell description={words.intro} title="Components gallery">
      {components.isPending ? (
        <GalleryLoading />
      ) : components.error ? (
        <InlineNotice
          onRetry={() => void components.refetch()}
          retrying={components.isFetching}
        >
          Couldn't load components.
        </InlineNotice>
      ) : published?.length === 0 ? (
        <PageEmpty icon={IconLayoutGrid} title={words.emptyTitle}>
          {words.empty}
        </PageEmpty>
      ) : (
        <div className={GRID}>
          {published?.map((component) => {
            const summary =
              galleryComponent(component.name)?.summary ??
              component.publishedDescription;
            return (
              /*
               * No status mark, unlike the Admin tiles. Everything listed here is published by
               * definition, so a pill saying so would be the same mark on every tile.
               *
               * The radii are concentric: a 16px card, 4px of padding, a 12px preview.
               */
              <Link
                className="liquid-card liquid-focus liquid-press flex flex-col rounded-2xl p-1 text-left transition-[background-color,transform] duration-fast ease-out hover:bg-[color-mix(in_oklch,var(--card),var(--foreground)_4%)]"
                data-testid={`gallery-${component.name}`}
                key={component.name}
                params={{ name: component.name }}
                to="/settings/components-gallery/$name"
              >
                <div className={PREVIEW}>
                  <SettingsItemBackground className="absolute inset-0 h-full w-full" />
                  <div className="absolute inset-0">
                    <ComponentPreview
                      kind={component.kind}
                      name={component.name}
                    />
                  </div>
                </div>
                <div className="flex flex-col gap-1 px-3 pt-3 pb-2.5">
                  <h2
                    className="truncate font-medium text-sm"
                    title={component.title}
                  >
                    {component.title}
                  </h2>
                  {/* Two lines always, so every tile in a row is the same height. */}
                  <p
                    className="line-clamp-2 min-h-[2lh] text-muted-foreground text-xs leading-relaxed max-sm:text-sm"
                    title={summary ?? undefined}
                  >
                    {summary}
                  </p>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </PageShell>
  );
}

/** Two tiles across, one on a phone, 12px apart. `PageShell` gives the gap under the header. */
const GRID = "grid w-full grid-cols-1 gap-3 sm:grid-cols-2";

/**
 * A tile's preview: a 12px inset on the wash, wider than tall so a phone's single column of tiles
 * is not a column of squares, and wider still on a phone, where a full-width 16:10 tile was 220px
 * of wash around a small drawing. The notice a preview can show instead of a drawing was written for
 * pale artwork, so here it takes the muted text colour, which reads on the wash in both themes.
 */
const PREVIEW =
  "relative aspect-[16/10] overflow-hidden rounded-lg max-sm:aspect-[5/2] [&_.text-slate-700]:text-muted-foreground";

/** The grid's own shape while the list loads: four tiles of the same size, so nothing shifts. */
function GalleryLoading() {
  return (
    <Loading
      className={cn(GRID, "liquid-fade-in [animation-delay:150ms]")}
      label="Loading components"
    >
      {["a", "b", "c", "d"].map((key) => (
        <div
          aria-hidden="true"
          className="liquid-card flex flex-col rounded-2xl p-1"
          key={key}
        >
          <ShimmerBar
            className="aspect-[16/10] max-sm:aspect-[5/2]"
            h="auto"
            radius={12}
          />
          <div className="flex flex-col gap-1 px-3 pt-3 pb-2.5">
            <ShimmerText lineHeight="1lh" w="40%" />
            <div className="flex min-h-[2lh] flex-col text-xs leading-relaxed max-sm:text-sm">
              <ShimmerText h={10} lineHeight="1lh" w="90%" />
              <ShimmerText h={10} lineHeight="1lh" w="60%" />
            </div>
          </div>
        </div>
      ))}
    </Loading>
  );
}
