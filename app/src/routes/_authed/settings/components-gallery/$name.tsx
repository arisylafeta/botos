import { IconCode, IconComponents, IconTag } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ComponentPreview } from "@/components/component-preview";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Loading, ShimmerBar, ShimmerText } from "@/components/liquid";
import { SettingsItemBackground } from "@/components/settings/background";
import { InlineNotice } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { componentListQueryOptions } from "@/lib/components/queries";
import { galleryComponent } from "@/lib/copilot/gallery-registry";

/** The same way back from every state this route can be in. */
const BACK = {
  label: "Components gallery",
  linkProps: { to: "/settings/components-gallery" },
} as const;

/**
 * One component, drawn as large as this column allows, and nothing to change.
 *
 * Deliberately not the Admin detail page with its controls hidden. That page is built out of four
 * mutations and three kinds of row; threading a read-only flag through all of it would leave every
 * row carrying a branch for a case it mostly does not have.
 */
export const Route = createFileRoute(
  "/_authed/settings/components-gallery/$name",
)({
  component: RouteComponent,
});

/** A read-only fact: the label on the left, the value against the right. */
function FactRow({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <Item size="sm">
      <ItemMedia variant="icon">{icon}</ItemMedia>
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
      </ItemContent>
      <ItemActions className="min-w-0 text-muted-foreground text-sm">
        {children}
      </ItemActions>
    </Item>
  );
}

function RouteComponent() {
  const { name } = Route.useParams();
  const components = useQuery(componentListQueryOptions());

  if (components.isPending) return <DetailLoading />;

  if (components.error) {
    return (
      <PageShell backButton={BACK} title="Components gallery">
        <InlineNotice
          onRetry={() => void components.refetch()}
          retrying={components.isFetching}
        >
          Couldn't load components.
        </InlineNotice>
      </PageShell>
    );
  }

  /*
   * Unpublished is treated as absent rather than as a component with a notice on it. Nothing can
   * draw one, so from here there is no difference between not published and not there.
   */
  const component = components.data?.find(
    (entry) => entry.name === name && entry.published,
  );

  if (!component) {
    return (
      <PageShell
        backButton={BACK}
        description="There's no component with that name."
        title="No such component"
      >
        <PageEmpty
          action={
            <Button
              render={<Link to="/settings/components-gallery" />}
              size="sm"
              variant="secondary"
            >
              Back to the gallery
            </Button>
          }
          icon={IconComponents}
          title={name}
        >
          It may have been removed or unpublished.
        </PageEmpty>
      </PageShell>
    );
  }

  return (
    <PageShell
      backButton={BACK}
      // What it shows, in the person's words; see the gallery's own page for why not the model's.
      description={
        galleryComponent(component.name)?.summary ??
        component.publishedDescription ??
        undefined
      }
      title={component.title}
    >
      {/* The gallery tile, large: a 16px card, 4px of padding, the 12px preview on its wash. */}
      <div className="liquid-card rounded-2xl p-1">
        <div className={PREVIEW}>
          <SettingsItemBackground className="absolute inset-0 h-full w-full" />
          <div className="absolute inset-0">
            <ComponentPreview kind={component.kind} name={component.name} />
          </div>
        </div>
      </div>

      <PageSection title="Details">
        <PageRows>
          <FactRow icon={<IconTag stroke={1.75} />} label="Kind">
            {component.kind}
          </FactRow>
          <Separator />
          <FactRow icon={<IconCode stroke={1.75} />} label="Called as">
            <code className="liquid-inset truncate rounded-sm px-1.5 py-0.5 font-mono text-[0.8125rem] text-foreground">
              {component.name}
            </code>
          </FactRow>
        </PageRows>
      </PageSection>
    </PageShell>
  );
}

/**
 * The preview's box: wide on a desktop, nearer square on a phone where a 2:1 strip would shrink the
 * component to a thumbnail. The notice a preview can show instead of a drawing was written for pale
 * artwork, so here it takes the muted text colour, which reads on the wash in both themes.
 */
const PREVIEW =
  "relative aspect-[4/3] overflow-hidden rounded-lg sm:aspect-[2/1] [&_.text-slate-700]:text-muted-foreground";

/** The page's own shape while the list loads: the header's two lines, the preview, the two facts. */
function DetailLoading() {
  return (
    <PageShell backButton={BACK} title="Components gallery">
      <Loading
        className="liquid-fade-in [animation-delay:150ms]"
        label="Loading the component"
      >
        <div aria-hidden="true" className="liquid-card rounded-2xl p-1">
          <ShimmerBar
            className="aspect-[4/3] sm:aspect-[2/1]"
            h="auto"
            radius={12}
          />
        </div>
        <div aria-hidden="true" className="mt-8 md:mt-10">
          <div className="flex min-h-8 items-center">
            <ShimmerText w={72} />
          </div>
          <PageRows>
            <div className="flex min-h-12 items-center gap-3 px-3 max-md:min-h-14">
              <ShimmerBar h={32} radius={8} w={32} />
              <ShimmerText w="30%" />
            </div>
            <div className="flex min-h-12 items-center gap-3 px-3 max-md:min-h-14">
              <ShimmerBar h={32} radius={8} w={32} />
              <ShimmerText w="24%" />
            </div>
          </PageRows>
        </div>
      </Loading>
    </PageShell>
  );
}
