import {
  IconBrain,
  IconDatabase,
  IconPlus,
  IconRobot,
  IconUser,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useId, useState } from "react";
import {
  FieldError,
  InlineNotice,
  PrimaryAction,
} from "@/components/connections/liquid-parts";
import { LoadingRows } from "@/components/layout/loading-rows";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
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
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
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
      <PrimaryAction
        icon={<IconPlus aria-hidden="true" className="size-4" />}
        iconPosition="start"
        onClick={() => {
          // Opening starts clean: no draft or failure left from an earlier attempt.
          setContent("");
          remember.reset();
          setOpen(true);
        }}
      >
        Remember a fact
      </PrimaryAction>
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
            <Button onClick={() => setOpen(false)} size="sm" variant="ghost">
              Cancel
            </Button>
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
  return (
    <PageSection
      action={action}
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
      ) : memories.data.length ? (
        <PageRows className="liquid-fade-in">
          {memories.data.map((memory, index) => (
            <Fragment key={memory.id}>
              {index > 0 ? <Separator /> : null}
              <MemoryRow
                botName={botName(memory.formedByAgentId)}
                memory={memory}
              />
            </Fragment>
          ))}
        </PageRows>
      ) : (
        <PageEmpty icon={IconBrain} title="No memories yet">
          Facts you add, and what your Bots learn about you, show up here.
        </PageEmpty>
      )}
    </PageSection>
  );
}

/**
 * One memory: the fact itself, then where it came from. Whether Bots use it is a switch; editing
 * its words opens a dialog, and confirming or forgetting it are the buttons beneath.
 */
function MemoryRow({
  memory,
  botName,
}: {
  memory: MemoryRecord;
  botName: string;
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
  const status = heldByIntelligence
    ? "Kept in the backend"
    : !memory.enabled
      ? "Turned off"
      : memory.formedBy === "bot"
        ? `Formed by ${botName}${memory.reviewState === "unreviewed" ? " · needs review" : ""}`
        : memory.reviewState === "unreviewed"
          ? "Imported · needs review"
          : "Reviewed";
  const SourceIcon = heldByIntelligence
    ? IconDatabase
    : memory.formedBy === "bot"
      ? IconRobot
      : IconUser;
  return (
    // The switch stays level with the fact's first line however far the fact wraps.
    <Item className="items-start" size="sm">
      <ItemContent className="min-w-0 gap-1">
        {/* The fact is the row. Three lines of it; the rest is in Edit. */}
        <ItemTitle
          className="line-clamp-3 block w-full whitespace-pre-wrap break-words"
          title={memory.content}
        >
          {memory.content}
        </ItemTitle>
        <p className="flex items-start gap-1.5 text-pretty text-muted-foreground text-xs max-sm:text-sm">
          <SourceIcon
            aria-hidden="true"
            className="mt-px size-3.5 shrink-0 max-sm:mt-0.5"
            stroke={1.75}
          />
          <span className="min-w-0">
            {memory.provenance} · {status}
          </span>
        </p>
        {memory.formedBy === "bot" && (
          <p className="text-pretty pl-5 text-muted-foreground text-xs tabular-nums max-sm:text-sm">
            From {memory.sourceApp ?? "a conversation"}
            {memory.observedAt
              ? `, read ${new Date(memory.observedAt).toLocaleString()}`
              : ""}
            {memory.sourceLink && (
              <>
                {" · "}
                <a
                  className="liquid-focus rounded-xs underline underline-offset-4 hover:text-foreground"
                  href={memory.sourceLink}
                  rel="noreferrer"
                  target="_blank"
                >
                  Open record
                </a>
              </>
            )}
          </p>
        )}
        {/* A set, so it wraps onto its own line rather than crowding the fact. Pulled left by the
            buttons' own padding, so their words line up with the fact above them. */}
        <ItemFooter className="mt-1 justify-start">
          <div className="-ml-3 flex flex-wrap gap-1">
            <Button
              onClick={() => {
                save.reset();
                setEditing(true);
              }}
              size="sm"
              variant="ghost"
            >
              Edit
            </Button>
            {memory.reviewState === "unreviewed" && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => update({ reviewState: "confirmed" })}
              >
                Confirm
              </Button>
            )}
            <Button
              className="border-transparent"
              size="sm"
              variant="destructive"
              disabled={forget.isPending}
              onClick={() => forget.mutate(memory.id)}
            >
              Forget
            </Button>
          </div>
        </ItemFooter>
        {!editing && (save.error || forget.error) && (
          <FieldError>
            {save.error?.message || forget.error?.message}
          </FieldError>
        )}
      </ItemContent>
      {heldByIntelligence ? null : (
        <ItemActions className="pt-0.5">
          {/* Binary and immediate: Bots stop or start using it when switched. */}
          <Switch
            aria-label={`Use this memory: ${clip(memory.content)}`}
            checked={memory.enabled}
            disabled={save.isPending}
            onCheckedChange={(enabled) => update({ enabled })}
          />
        </ItemActions>
      )}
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
          <DialogDescription>{memory.provenance}</DialogDescription>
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
          <Button onClick={onClose} size="sm" variant="ghost">
            Cancel
          </Button>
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
