import {
  IconBrain,
  IconDatabase,
  IconDots,
  IconPin,
  IconPinFilled,
  IconPlus,
  IconRobot,
  IconUser,
  IconWorld,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useId, useState } from "react";
import {
  FieldError,
  InlineNotice,
  StatusPill,
} from "@/components/connections/liquid-parts";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import {
  PrimaryButton,
  SegmentedTabs,
  Shimmer,
  ShimmerGroup,
  type UseConfirm,
  useConfirm,
} from "@/components/liquid";
import { GroupedListSkeleton } from "@/components/skeletons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogCancel,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  createMemoryMutationOptions,
  deleteMemoryMutationOptions,
  type MemoryChange,
  type MemoryRecord,
  memoriesQueryOptions,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { queryClient } from "@/query-client";

/**
 * A fact the person tells their Bots directly. It reaches every one of them.
 *
 * The page's one primary verb, so it is a button for `PageShell`'s `action` that opens a dialog,
 * rather than a form standing above the list somebody came to read.
 */
export function RememberFact() {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState("");
  const formId = useId();
  const remember = useMutation(createMemoryMutationOptions(queryClient));
  return (
    <>
      <PrimaryButton
        className="shrink-0 font-medium"
        icon={<IconPlus aria-hidden="true" />}
        iconPosition="start"
        size="sm"
        onClick={() => {
          // Opening starts clean: no draft or failure left from an earlier attempt.
          setContent("");
          remember.reset();
          setOpen(true);
        }}
      >
        Remember a fact
      </PrimaryButton>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remember a fact</DialogTitle>
            <DialogDescription>All your Bots will know it.</DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 flex flex-col gap-3">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form
              id={formId}
              onSubmit={(event) => {
                event.preventDefault();
                remember.mutate(content, {
                  onSuccess: () => {
                    setContent("");
                    setOpen(false);
                  },
                });
              }}
            >
              <Field>
                <FieldLabel htmlFor={`${formId}-content`}>
                  Something you want your Bots to know
                </FieldLabel>
                <Textarea
                  className="min-h-24"
                  id={`${formId}-content`}
                  required
                  maxLength={6000}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="I prefer meetings in the morning."
                />
              </Field>
            </form>
            {remember.error ? (
              <FieldError>{remember.error.message}</FieldError>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <DialogCancel size="sm" />
            <Button
              disabled={remember.isPending || !content.trim()}
              form={formId}
              size="sm"
              type="submit"
            >
              Remember
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Everything the person's Bots remember about them, with who formed each memory. `action` and
 * `description` belong to the section, since the page heading above it is the whole Plugins screen.
 */
export function MemoryList({
  action,
  description,
}: {
  action?: ReactNode;
  description?: ReactNode;
} = {}) {
  const memories = useQuery(memoriesQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const botName = (id: string | null) =>
    agents.data?.find((agent) => agent.id === id)?.name ?? "your Bot";
  // One alert for the whole list, so no row carries a glass pane of its own.
  const { confirm, dialog } = useConfirm();
  const [view, setView] = useState<MemoryView>("all");
  const all = memories.data ?? [];
  const shown = all.filter(VIEW_FILTER[view]);
  return (
    <PageSection
      action={action}
      description={description}
      title="Your memories"
    >
      {memories.isPending ? (
        /*
         * The loaded list's own shape: the view tabs (34px, a block of their own below) above the
         * card of rows, so nothing moves down when the memories land.
         */
        <ShimmerGroup label="Loading your memories">
          <Shimmer className="mt-3 max-w-full" h={34} round w={264} />
          <GroupedListSkeleton media="none" nested />
        </ShimmerGroup>
      ) : memories.error ? (
        <InlineNotice
          className="mt-3"
          onRetry={() => void memories.refetch()}
          retrying={memories.isFetching}
        >
          {memories.error.message}
        </InlineNotice>
      ) : all.length ? (
        <div className="liquid-fade-in">
          {/* Four ways to slice memories: All, All Bots (shared), Standing Rules, and Per-Bot. */}
          <SegmentedTabs
            aria-label="Which memories to show"
            // A block of its own, so its height is the control's 34px and not a text line's.
            className="mt-3 flex w-fit flex-wrap"
            onValueChange={setView}
            options={[
              { value: "all", label: "All", count: all.length },
              {
                value: "all_bots",
                label: "All Bots",
                count: all.filter(VIEW_FILTER.all_bots).length,
              },
              {
                value: "standing_rules",
                label: "Standing Rules",
                count: all.filter(VIEW_FILTER.standing_rules).length,
              },
              {
                value: "per_bot",
                label: "Per-Bot",
                count: all.filter(VIEW_FILTER.per_bot).length,
              },
            ]}
            value={view}
          />
          <PageRows>
            {shown.length ? (
              shown.map((memory, index) => (
                <Fragment key={memory.id}>
                  {index > 0 ? <Separator /> : null}
                  <MemoryRow
                    botName={botName(memory.formedByBotId)}
                    confirm={confirm}
                    memory={memory}
                  />
                </Fragment>
              ))
            ) : (
              <PageEmpty inline>
                {view === "standing_rules"
                  ? "No standing rules pinned yet."
                  : view === "all_bots"
                    ? "No memories shared across all Bots yet."
                    : "No per-Bot memories yet."}
              </PageEmpty>
            )}
          </PageRows>
        </div>
      ) : (
        <PageEmpty icon={IconBrain} title="No memories yet">
          Facts you add, and what your Bots learn about you, show up here.
        </PageEmpty>
      )}
      {dialog}
    </PageSection>
  );
}

type MemoryView = "all" | "all_bots" | "standing_rules" | "per_bot";

function effectiveScope(memory: MemoryRecord): "user_global" | "bot_private" {
  return (
    memory.scope ??
    (memory.formedBy === "person" || memory.formedBy === "intelligence"
      ? "user_global"
      : "bot_private")
  );
}

/** Four calm views over the person's memories: All, All Bots, Standing Rules, and Per-Bot. */
const VIEW_FILTER: Record<MemoryView, (memory: MemoryRecord) => boolean> = {
  all: () => true,
  all_bots: (memory) => effectiveScope(memory) === "user_global",
  standing_rules: (memory) =>
    Boolean(memory.pinned) && memory.kind === "procedural",
  per_bot: (memory) => effectiveScope(memory) === "bot_private",
};

/** A date and a time, short enough to sit in a row's one meta line. */
const WHEN = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/**
 * One memory, in two lines and one cluster: the fact itself, then one line saying where it came
 * from, and at the row's end whether Bots use it (a switch) and a menu with everything else (Edit,
 * Confirm, Open record, Forget). Forgetting can't be taken back, so the list's one alert asks first.
 */
function MemoryRow({
  memory,
  botName,
  confirm,
}: {
  memory: MemoryRecord;
  botName: string;
  confirm: UseConfirm["confirm"];
}) {
  const [editing, setEditing] = useState(false);
  const save = useMutation(updateMemoryMutationOptions(queryClient));
  const forget = useMutation(deleteMemoryMutationOptions(queryClient));
  const update = (input: MemoryChange) => save.mutate({ id: memory.id, input });
  // Intelligence keeps only the words of a memory it holds for this person, so it can be edited or
  // forgotten here but not paused or reviewed.
  const heldByIntelligence = memory.formedBy === "intelligence";
  const isAppSourced = Boolean(memory.sourceId || memory.sourceRef);
  const canToggleScope = !isAppSourced && Boolean(memory.formedByBotId);
  const scope = effectiveScope(memory);
  const isGlobal = scope === "user_global";
  const isPinned = Boolean(memory.pinned);
  const isStandingRule = isPinned && memory.kind === "procedural";
  const unreviewed = !heldByIntelligence && memory.reviewState === "unreviewed";
  const status = heldByIntelligence
    ? "Kept in the backend"
    : !memory.enabled
      ? "Turned off"
      : memory.formedBy === "bot"
        ? `Formed by ${botName}`
        : unreviewed
          ? "Imported"
          : "Reviewed";
  const origin =
    memory.formedBy === "bot"
      ? `From ${memory.sourceApp ?? "a conversation"}${
          memory.observedAt
            ? `, read ${WHEN.format(new Date(memory.observedAt))}`
            : ""
        }`
      : null;
  const meta = [memory.provenance, status, origin].filter(Boolean).join(" · ");
  const SourceIcon = heldByIntelligence
    ? IconDatabase
    : memory.formedBy === "bot"
      ? IconRobot
      : IconUser;
  const failure = editing ? null : (save.error ?? forget.error);
  return (
    <Item className="flex-nowrap" size="sm">
      <ItemContent className="min-w-0 basis-0 gap-1">
        {/* The fact is the row. Two lines of it; the rest is in Edit. */}
        <ItemTitle className="w-full" title={memory.content}>
          {/* In a span of its own: `ItemTitle` cuts bare text to one line, and a fact gets two. */}
          <span className="line-clamp-2 min-w-0 whitespace-pre-wrap break-words">
            {memory.content}
          </span>
        </ItemTitle>
        <p
          className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs tabular-nums"
          title={meta}
        >
          <SourceIcon
            aria-hidden="true"
            className="size-3.5 shrink-0"
            stroke={1.75}
          />
          <span className="min-w-0 truncate">{meta}</span>
        </p>
        {unreviewed ? (
          <StatusPill className="mt-1 self-start sm:hidden" tone="warning">
            Needs review
          </StatusPill>
        ) : null}
        {failure ? <FieldError>{failure.message}</FieldError> : null}
      </ItemContent>
      {/* On the title's line at every width: the switch, then the menu. The switch is named for a
          screen reader by the fact it turns on and off. */}
      <ItemActions className="shrink-0 gap-1.5 self-start">
        {isStandingRule ? (
          <StatusPill className="max-sm:hidden" tone="neutral">
            Standing rule
          </StatusPill>
        ) : isPinned ? (
          <StatusPill className="max-sm:hidden" tone="neutral">
            Pinned
          </StatusPill>
        ) : null}
        {unreviewed ? (
          <StatusPill className="max-sm:hidden" tone="warning">
            Needs review
          </StatusPill>
        ) : null}
        {heldByIntelligence ? null : (
          <>
            {isAppSourced ? null : (
              <Button
                aria-label={
                  isPinned
                    ? `Unpin memory: ${clip(memory.content)}`
                    : `Pin standing rule: ${clip(memory.content)}`
                }
                aria-pressed={isPinned}
                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                disabled={save.isPending}
                onClick={() =>
                  update(
                    isPinned
                      ? { pinned: false }
                      : { pinned: true, kind: "procedural" },
                  )
                }
                size="sm"
                title={isPinned ? "Unpin" : "Pin as standing rule"}
                type="button"
                variant={isPinned ? "secondary" : "ghost"}
              >
                {isPinned ? (
                  <IconPinFilled aria-hidden="true" className="size-3.5" />
                ) : (
                  <IconPin aria-hidden="true" className="size-3.5" />
                )}
                <span className="max-md:hidden">
                  {isPinned ? "Pinned" : "Pin"}
                </span>
              </Button>
            )}
            {canToggleScope ? (
              <Button
                aria-label={
                  isGlobal
                    ? `Switch to just this Bot: ${clip(memory.content)}`
                    : `Share with all Bots: ${clip(memory.content)}`
                }
                aria-pressed={isGlobal}
                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                disabled={save.isPending}
                onClick={() =>
                  update({ scope: isGlobal ? "bot_private" : "user_global" })
                }
                size="sm"
                title={
                  isGlobal
                    ? "Shared across all Bots — click to limit to just this Bot"
                    : "Just this Bot — click to share with all Bots"
                }
                type="button"
                variant="ghost"
              >
                {isGlobal ? (
                  <IconWorld aria-hidden="true" className="size-3.5" />
                ) : (
                  <IconRobot aria-hidden="true" className="size-3.5" />
                )}
                <span className="max-md:hidden">
                  {isGlobal ? "All Bots" : "Just this Bot"}
                </span>
              </Button>
            ) : null}
            {/* Binary and immediate: Bots stop or start using it when switched. */}
            <Switch
              aria-label={`Use this memory: ${clip(memory.content)}`}
              checked={memory.enabled}
              disabled={save.isPending}
              onCheckedChange={(enabled) => update({ enabled })}
            />
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`More for this memory: ${clip(memory.content)}`}
                className="max-sm:-my-1.5 max-sm:size-11"
                size="icon-sm"
                variant="ghost"
              >
                <IconDots />
              </Button>
            }
          />
          <DropdownMenuContent align="end" className="w-auto min-w-40">
            <DropdownMenuGroup>
              <DropdownMenuItem
                onClick={() => {
                  save.reset();
                  setEditing(true);
                }}
              >
                Edit
              </DropdownMenuItem>
              {unreviewed ? (
                <DropdownMenuItem
                  onClick={() => update({ reviewState: "confirmed" })}
                >
                  Confirm
                </DropdownMenuItem>
              ) : null}
              {memory.sourceLink ? (
                <DropdownMenuItem
                  render={
                    <a
                      href={memory.sourceLink}
                      rel="noreferrer"
                      target="_blank"
                    />
                  }
                >
                  Open record
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                disabled={forget.isPending}
                onClick={async () => {
                  if (
                    await confirm({
                      title: "Forget this memory?",
                      description: `“${clip(memory.content)}”`,
                      confirmLabel: "Forget Memory",
                    })
                  )
                    forget.mutate(memory.id);
                }}
                variant="destructive"
              >
                Forget
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
      {editing ? (
        <EditMemoryDialog
          memory={memory}
          onClose={() => setEditing(false)}
          onSave={(content) =>
            save.mutate(
              { id: memory.id, input: { content } },
              { onSuccess: () => setEditing(false) },
            )
          }
          error={save.error?.message ?? null}
          saving={save.isPending}
        />
      ) : null}
    </Item>
  );
}

/** A memory's words, cut short enough to name the switch beside them. */
function clip(content: string) {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** The memory's words in a dialog. Saving rewrites them; the server records it as edited. */
function EditMemoryDialog({
  memory,
  saving,
  error,
  onSave,
  onClose,
}: {
  memory: MemoryRecord;
  saving: boolean;
  error: string | null;
  onSave: (content: string) => void;
  onClose: () => void;
}) {
  const [content, setContent] = useState(memory.content);
  const id = useId();
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit memory</DialogTitle>
          <DialogDescription>Change what your Bots remember.</DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 flex flex-col gap-3">
          <Field>
            <FieldLabel className="sr-only" htmlFor={id}>
              Memory
            </FieldLabel>
            <Textarea
              autoFocus
              id={id}
              maxLength={6000}
              onChange={(event) => setContent(event.target.value)}
              rows={5}
              value={content}
            />
          </Field>
          {error ? <FieldError>{error}</FieldError> : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <DialogCancel size="sm" />
          <Button
            disabled={saving || !content.trim()}
            onClick={() => onSave(content)}
            size="sm"
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
