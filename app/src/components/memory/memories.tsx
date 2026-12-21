import {
  IconBrain,
  IconDatabase,
  IconDots,
  IconPlus,
  IconRobot,
  IconUser,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import {
  FieldError,
  InlineNotice,
  StatusPill,
} from "@/components/connections/liquid-parts";
import { LoadingRows } from "@/components/layout/loading-rows";
import { PageEmpty } from "@/components/layout/page-shell";
import {
  REVEAL_ON_CARD_HOVER,
  WorkspaceCard,
  WorkspaceGrid,
  WorkspaceSection,
} from "@/components/layout/workspace-shell";
import {
  PrimaryButton,
  SegmentedTabs,
  type UseConfirm,
  useConfirm,
} from "@/components/liquid";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  createMemoryMutationOptions,
  deleteMemoryMutationOptions,
  type MemoryRecord,
  memoriesQueryOptions,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { cn } from "@/lib/utils";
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
    <WorkspaceSection
      action={action}
      count={memories.data ? all.length : undefined}
      description={description}
      title="Your memories"
    >
      {memories.isPending ? (
        <LoadingRows label="Loading your memories" media="none" />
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
          {/* Three ways to read the one list. The counts say whether a view is worth opening. */}
          <SegmentedTabs
            aria-label="Which memories to show"
            className="mt-3"
            onValueChange={setView}
            options={[
              { value: "all", label: "All", count: all.length },
              {
                value: "review",
                label: "Needs review",
                count: all.filter(VIEW_FILTER.review).length,
              },
              {
                value: "off",
                label: "Turned off",
                count: all.filter(VIEW_FILTER.off).length,
              },
            ]}
            value={view}
          />
          {shown.length ? (
            <WorkspaceGrid cols={2} as="ul">
              {shown.map((memory) => (
                <li className="min-w-0" key={memory.id}>
                  <MemoryRow
                    botName={botName(memory.formedByBotId)}
                    confirm={confirm}
                    memory={memory}
                  />
                </li>
              ))}
            </WorkspaceGrid>
          ) : (
            <WorkspaceCard className="mt-3 p-1">
              <PageEmpty inline>
                {view === "review"
                  ? "Nothing needs your review."
                  : "No memory is turned off."}
              </PageEmpty>
            </WorkspaceCard>
          )}
        </div>
      ) : (
        <PageEmpty icon={IconBrain} title="No memories yet">
          Facts you add, and what your Bots learn about you, show up here.
        </PageEmpty>
      )}
      {dialog}
    </WorkspaceSection>
  );
}

type MemoryView = "all" | "review" | "off";

/** Intelligence keeps only a memory's words, so one it holds is never paused or waiting for review. */
const VIEW_FILTER: Record<MemoryView, (memory: MemoryRecord) => boolean> = {
  all: () => true,
  review: (memory) =>
    memory.formedBy !== "intelligence" && memory.reviewState === "unreviewed",
  off: (memory) => memory.formedBy !== "intelligence" && !memory.enabled,
};

/** A date and a time, short enough to sit in a row's one meta line. */
const WHEN = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/**
 * One memory, as a card: the fact itself, one line saying where it came from, and a footer with who
 * it belongs to, whether Bots use it (a switch) and a menu with everything else (Edit, Confirm, Open
 * record, Forget). Forgetting can't be taken back, so the list's one alert asks first.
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
  const update = (input: {
    content?: string;
    enabled?: boolean;
    reviewState?: "confirmed";
  }) => save.mutate({ id: memory.id, input });
  // Intelligence keeps only the words of a memory it holds for this person, so it can be edited or
  // forgotten here but not paused or reviewed.
  const heldByIntelligence = memory.formedBy === "intelligence";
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
  // Who it belongs to, as the card's badge: a fact the person added reaches every Bot.
  const attribution = heldByIntelligence
    ? "Backend"
    : memory.formedBy === "bot"
      ? botName
      : "Shared";
  const SourceIcon = heldByIntelligence
    ? IconDatabase
    : memory.formedBy === "bot"
      ? IconRobot
      : IconUser;
  const failure = editing ? null : (save.error ?? forget.error);
  return (
    <WorkspaceCard
      className={cn(
        "flex h-full flex-col gap-2",
        !heldByIntelligence && !memory.enabled && "bg-transparent",
      )}
    >
      {/* The fact is the card. Four lines of it; the rest is in Edit. */}
      <p
        className={cn(
          "line-clamp-4 min-w-0 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed",
          !heldByIntelligence && !memory.enabled
            ? "text-muted-foreground"
            : "text-foreground",
        )}
        title={memory.content}
      >
        {memory.content}
      </p>
      <p
        className="min-w-0 truncate text-[12px] text-muted-foreground tabular-nums"
        title={meta}
      >
        {meta}
      </p>
      {failure ? <FieldError>{failure.message}</FieldError> : null}
      {/* The switch is named for a screen reader by the fact it turns on and off. */}
      <div className="mt-auto flex min-h-7 items-center gap-1.5 pt-1">
        <span
          className="inline-flex h-5 min-w-0 items-center gap-1 rounded-full bg-foreground/[0.06] px-2 font-medium text-[11px] text-muted-foreground"
          title={attribution}
        >
          <SourceIcon
            aria-hidden="true"
            className="size-3 shrink-0"
            stroke={1.75}
          />
          <span className="truncate">{attribution}</span>
        </span>
        {unreviewed ? (
          <StatusPill tone="warning">Needs review</StatusPill>
        ) : null}
        <span className="flex-1" />
        {heldByIntelligence ? null : (
          // Binary and immediate: Bots stop or start using it when switched.
          <Switch
            aria-label={`Use this memory: ${clip(memory.content)}`}
            checked={memory.enabled}
            disabled={save.isPending}
            onCheckedChange={(enabled) => update({ enabled })}
          />
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`More for this memory: ${clip(memory.content)}`}
                className={cn(
                  "max-sm:-my-1.5 max-sm:size-11",
                  REVEAL_ON_CARD_HOVER,
                )}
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
      </div>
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
    </WorkspaceCard>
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
