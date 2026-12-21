import {
  IconAlertTriangle,
  IconChevronRight,
  IconClock,
  IconCode,
  IconComponentsOff,
  IconDatabase,
  IconFileText,
  IconTag,
  IconUsers,
  IconWorld,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { AdminComponentPreview } from "@/components/component-preview";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Loading, ShimmerBar } from "@/components/liquid";
import {
  CodeChip,
  InlineNotice,
  surface,
} from "@/components/manage/liquid-parts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useBotListScope } from "@/lib/agents/list-scope";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  saveComponentDraftMutationOptions,
  setComponentFunctionMutationOptions,
  setComponentGrantMutationOptions,
  setComponentPublishedMutationOptions,
} from "@/lib/components/mutations";
import {
  type ComponentRecord,
  componentFunctionsQueryOptions,
  componentListQueryOptions,
  type DataFunctionSummary,
  PLAYGROUND_KIND,
} from "@/lib/components/queries";
import {
  galleryComponent,
  RENDERABLE_NAMES,
} from "@/lib/copilot/gallery-registry";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Governance for one compiled component: publication, per-Bot grants, the model-facing description,
 * and which data functions it may read.
 */
/** The same way back from every state this route can be in. */
const BACK = {
  label: "UI components",
  linkProps: { to: "/admin/components" },
} as const;

export const Route = createFileRoute("/_authed/admin/components/$name")({
  component: RouteComponent,
});

function RouteComponent() {
  const { name } = Route.useParams();
  const components = useQuery(componentListQueryOptions());
  const agents = useQuery(agentListQueryOptions(false, useBotListScope()));
  const dataFunctions = useQuery(componentFunctionsQueryOptions(name));

  const setGrant = useMutation(setComponentGrantMutationOptions(queryClient));
  const setFunction = useMutation(
    setComponentFunctionMutationOptions(queryClient),
  );
  const setPublished = useMutation(
    setComponentPublishedMutationOptions(queryClient),
  );
  const saveDraft = useMutation(saveComponentDraftMutationOptions(queryClient));

  /*
   * Read out of the list rather than held in state, so a change made here is reflected here.
   */
  const component = components.data?.find((entry) => entry.name === name);

  /*
   * Pending first, as the page's own shape: "no such component" while the list is still in flight
   * says something false about a component that is about to appear.
   */
  if (components.isPending) {
    return (
      <PageShell backButton={BACK} title="UI components">
        <Loading label="Loading the component">
          <ShimmerBar className="aspect-[2/1]" h="auto" radius={14} />
        </Loading>
        <LoadingRows className="mt-8" label="Loading its settings" rows={4} />
      </PageShell>
    );
  }

  if (components.error) {
    return (
      <PageShell backButton={BACK} title="UI components">
        <InlineNotice
          onRetry={() => void components.refetch()}
          retrying={components.isRefetching}
          title="Couldn't load this component"
        >
          Check your connection, then try again.
        </InlineNotice>
      </PageShell>
    );
  }

  if (!component) {
    /*
     * A name in the URL is a claim, not a promise: it can be stale, mistyped, or a component this
     * build no longer ships.
     */
    return (
      <PageShell backButton={BACK} title="No such component">
        <PageEmpty
          action={
            <Button
              render={<Link to="/admin/components" />}
              size="sm"
              variant="secondary"
            >
              Back to components
            </Button>
          }
          icon={IconComponentsOff}
          title={`There is no component named ${name}`}
        >
          It may have been renamed, or this deployment no longer ships it.
        </PageEmpty>
      </PageShell>
    );
  }

  return (
    /*
     * Keyed on the name so the draft is seeded from the component actually being looked at. The
     * route component is reused when only the parameter changes, so without it the text held from
     * the last one opened would be what a save wrote back.
     */
    <ComponentDetail
      bots={agents.data ?? []}
      component={component}
      dataFunctions={dataFunctions.data ?? []}
      key={component.name}
      onPublish={(published) => setPublished.mutate({ name, published })}
      onSaveDraft={(description) =>
        saveDraft.mutate({ component, description })
      }
      onSetFunction={(functionName, granted) =>
        setFunction.mutate({ functionName, granted, name })
      }
      onSetGrant={(agentId, granted) =>
        setGrant.mutate({ agentId, granted, name })
      }
    />
  );
}

/**
 * The stage a preview is drawn on: the app's own ambient wash, so it follows the theme and the skin.
 * The preview's own notice is written for a pale artwork, so its colour is set back to a token here.
 *
 * A component with nothing to draw here says so in one line, and a one-line notice does not need a
 * stage half the screen tall: it gets a shallow one.
 *
 * The stage is the surface: an inset on the page with a hairline of its own, not a card holding a
 * second card.
 */
const PREVIEW_STAGE =
  "glass-backdrop relative aspect-[2/1] overflow-hidden rounded-card ring-1 ring-hairline ring-inset has-[.text-slate-700]:aspect-[4/1] max-sm:has-[.text-slate-700]:aspect-[3/1] [&_.text-slate-700]:text-muted-foreground [&_.text-slate-700]:text-sm";

/** Which sub-dialog is open, if any. */
type Sheet = "description" | "grants" | "functions" | null;

/**
 * A row that states something and cannot be changed. No chevron, because there is nothing behind it.
 */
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
      <ItemActions className="text-muted-foreground text-sm">
        {children}
      </ItemActions>
    </Item>
  );
}

/**
 * A row whose detail is a dialog. The whole row is the button, as it is in the settings screens this
 * follows — a chevron on the right announces where it goes, but it is not the only thing you can hit.
 */
function SheetRow({
  icon,
  label,
  summary,
  onOpen,
  testId,
}: {
  icon: ReactNode;
  label: string;
  summary: string;
  onOpen: () => void;
  testId: string;
}) {
  return (
    <Item
      className="w-full text-left"
      /*
       * No children on the render element. `useRender` merges props, and children given here would
       * replace the row's own — which is how this first drew as three empty rows. The button takes
       * its accessible name from the title and summary inside instead.
       */
      render={<button data-testid={testId} onClick={onOpen} type="button" />}
      size="sm"
    >
      <ItemMedia variant="icon">{icon}</ItemMedia>
      <ItemContent>
        <ItemTitle>{label}</ItemTitle>
        <ItemDescription>{summary}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * One component in full: what it is, what it looks like, what the model is told about it, and who
 * may use it.
 *
 * Settings-screen shape rather than a form. Each row states where something stands and, if it can be
 * changed, opens a dialog to change it; nothing is saved by a button at the bottom of the page,
 * because there is no page-level state to save. Publication and the grants take effect as they are
 * switched, and the description is the one thing held while it is being typed — which is why it is
 * the only dialog with a Cancel.
 */
function ComponentDetail({
  component,
  bots,
  dataFunctions,
  onSetGrant,
  onSetFunction,
  onPublish,
  onSaveDraft,
}: {
  component: ComponentRecord;
  bots: { id: string; name: string; avatarSeed: string }[];
  dataFunctions: DataFunctionSummary[];
  onSetGrant: (agentId: string, granted: boolean) => void;
  onSetFunction: (functionName: string, granted: boolean) => void;
  onPublish: (published: boolean) => void;
  onSaveDraft: (description: string) => void;
}) {
  const [sheet, setSheet] = useState<Sheet>(null);
  const [draft, setDraft] = useState(component.draftDescription);
  const withheld = new Set(component.withheldFrom);
  const heldFunctions = new Set(component.functions);
  const renderable =
    RENDERABLE_NAMES.has(component.name) || component.kind === PLAYGROUND_KIND;

  const granted = bots.filter((bot) => !withheld.has(bot.id));
  const held = dataFunctions.filter((fn) => heldFunctions.has(fn.name));

  const grantSummary =
    bots.length === 0
      ? "No Bots yet"
      : granted.length === bots.length
        ? `All ${bots.length} Bots`
        : granted.length === 0
          ? "No Bots"
          : `${granted.length} of ${bots.length} Bots`;

  const functionSummary =
    dataFunctions.length === 0
      ? "This deployment has no data functions"
      : held.length === 0
        ? "Nothing. It shows only what the Bot passes it."
        : held.map((fn) => fn.name).join(", ");

  return (
    <PageShell
      backButton={BACK}
      description={
        component.publishedDescription ?? "Not published. No Bot can see it."
      }
      title={component.title}
    >
      {/*
       * The render at the top of the page, on a stage of its own. A built-in component with no
       * sample has nothing to put on that stage, so it gets one line instead of an empty tile.
       */}
      {component.kind !== "sandboxed" &&
      galleryComponent(component.name) &&
      !galleryComponent(component.name)?.preview ? (
        <InlineNotice tone="info">
          This one is only drawn in a conversation, so there's no preview.
        </InlineNotice>
      ) : (
        <div className={cn(PREVIEW_STAGE, surface.fadeIn)}>
          <div className="absolute inset-0">
            <AdminComponentPreview
              kind={component.kind}
              name={component.name}
            />
          </div>
        </div>
      )}

      <PageSection
        description="Describe this component and choose which Bots can display it."
        title="Configuration"
      >
        <PageRows>
          {/*
           * First, and only when it applies: a component this build cannot draw is a fact that
           * outranks everything under it, because none of it can have any effect.
           */}
          {renderable ? null : (
            <>
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconAlertTriangle className="text-warning" />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>Not in this build</ItemTitle>
                  <ItemDescription>
                    Supabots can't draw it. The settings below have no effect.
                  </ItemDescription>
                </ItemContent>
              </Item>
              <Separator />
            </>
          )}

          <Item size="sm">
            <ItemMedia variant="icon">
              <IconWorld />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Published</ItemTitle>
              <ItemDescription>
                {component.published
                  ? "Bots can answer with it."
                  : "No Bot can use it."}
                {component.hasUnpublishedChanges
                  ? " The description has unpublished changes."
                  : null}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label="Published"
                checked={component.published}
                data-testid={`publish-${component.name}`}
                onCheckedChange={onPublish}
              />
            </ItemActions>
          </Item>

          <Separator />

          <SheetRow
            icon={<IconFileText />}
            label="Description"
            onOpen={() => setSheet("description")}
            summary={component.draftDescription || "Nothing yet"}
            testId={`description-${component.name}`}
          />

          <Separator />

          <SheetRow
            icon={<IconUsers />}
            label="Available to"
            onOpen={() => setSheet("grants")}
            summary={grantSummary}
            testId={`grants-${component.name}`}
          />

          <Separator />

          <SheetRow
            icon={<IconDatabase />}
            label="Can read"
            onOpen={() => setSheet("functions")}
            summary={functionSummary}
            testId={`functions-${component.name}`}
          />
        </PageRows>
      </PageSection>

      <PageSection title="Details">
        <PageRows>
          <FactRow icon={<IconTag />} label="Kind">
            {component.kind}
          </FactRow>
          <Separator />
          <FactRow icon={<IconCode />} label="Called as">
            <CodeChip>{component.name}</CodeChip>
          </FactRow>
          <Separator />
          <FactRow icon={<IconClock />} label="Last changed">
            {new Date(component.updatedAt).toLocaleString()}
            {component.updatedBy ? ` by ${component.updatedBy}` : null}
          </FactRow>
        </PageRows>
      </PageSection>

      {/*
       * The one dialog holding state of its own, so the one with something to discard. The draft is
       * reset on close either way, so reopening reads what is actually stored rather than what was
       * abandoned.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setSheet(null);
            setDraft(component.draftDescription);
          }
        }}
        open={sheet === "description"}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Description</DialogTitle>
            <DialogDescription>
              What the model reads when it decides to use this. It has no effect
              until the component is published.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Field>
              <FieldLabel htmlFor="component-description">
                Description
              </FieldLabel>
              <Textarea
                id="component-description"
                onChange={(event) => setDraft(event.target.value)}
                rows={6}
                value={draft}
              />
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button
              onClick={() => {
                setSheet(null);
                setDraft(component.draftDescription);
              }}
              size="sm"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                onSaveDraft(draft);
                setSheet(null);
              }}
              size="sm"
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Grants take effect as they are switched, so there is nothing here to save or to discard. */}
      <Dialog
        onOpenChange={(open) => !open && setSheet(null)}
        open={sheet === "grants"}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Available to</DialogTitle>
            <DialogDescription>
              Turn a Bot off and it never learns this component exists. Changes
              apply right away.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {bots.length === 0 ? (
              <p className={cn(surface.inset, "p-4 text-muted-foreground")}>
                No Bots yet. Create one and it shows here.
              </p>
            ) : (
              <div className={cn(surface.inset, "flex flex-col p-1")}>
                {bots.map((bot, index) => {
                  const has = !withheld.has(bot.id);
                  return (
                    <div key={bot.id}>
                      {index === 0 ? null : <div className={surface.divider} />}
                      <Item size="sm">
                        <ItemMedia>
                          <AbstractAvatar
                            name={bot.name}
                            seed={bot.avatarSeed}
                            size={28}
                          />
                        </ItemMedia>
                        <ItemContent>
                          <ItemTitle>{bot.name}</ItemTitle>
                        </ItemContent>
                        <ItemActions>
                          <Switch
                            aria-label={bot.name}
                            checked={has}
                            data-testid={`grant-${component.name}-${bot.id}`}
                            onCheckedChange={(next) => onSetGrant(bot.id, next)}
                          />
                        </ItemActions>
                      </Item>
                    </div>
                  );
                })}
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              onClick={() => setSheet(null)}
              size="sm"
              variant="secondary"
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        onOpenChange={(open) => !open && setSheet(null)}
        open={sheet === "functions"}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Can read</DialogTitle>
            <DialogDescription>
              The data this component can fetch to draw itself. This is separate
              from Available to. With all of these off, it shows only what the
              Bot passes it. Every read shows in Activity. Changes apply right
              away.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {dataFunctions.length === 0 ? (
              <p className={cn(surface.inset, "p-4 text-muted-foreground")}>
                This deployment has no data functions.
              </p>
            ) : (
              <div className={cn(surface.inset, "flex flex-col p-1")}>
                {dataFunctions.map((fn, index) => {
                  const has = heldFunctions.has(fn.name);
                  return (
                    <div key={fn.name}>
                      {index === 0 ? null : <div className={surface.divider} />}
                      <Item size="sm">
                        <ItemMedia variant="icon">
                          <IconDatabase />
                        </ItemMedia>
                        <ItemContent>
                          <ItemTitle>{fn.name}</ItemTitle>
                          <ItemDescription>{fn.description}</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Switch
                            aria-label={fn.name}
                            checked={has}
                            data-testid={`function-${component.name}-${fn.name}`}
                            onCheckedChange={(next) =>
                              onSetFunction(fn.name, next)
                            }
                          />
                        </ItemActions>
                      </Item>
                    </div>
                  );
                })}
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              onClick={() => setSheet(null)}
              size="sm"
              variant="secondary"
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
