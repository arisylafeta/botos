import {
  IconArrowUpRight,
  IconCheck,
  IconDatabase,
  IconExternalLink,
  IconPinFilled,
  IconRobot,
  IconTrash,
  IconUser,
} from "@tabler/icons-react";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { InfoTip, Notice, Pill, useConfirm } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteMemoryMutationOptions,
  type MemoryChange,
  type MemoryKind,
  type MemoryRecord,
  type MemoryScope,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { queryClient } from "@/query-client";

const TIMESTAMP = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const KIND_OPTIONS: Array<{ value: MemoryKind; label: string }> = [
  { value: "semantic", label: "Semantic" },
  { value: "procedural", label: "Procedural" },
  { value: "episodic", label: "Episodic" },
];

function effectiveScope(memory: MemoryRecord): MemoryScope {
  return (
    memory.scope ??
    (memory.formedBy === "person" || memory.formedBy === "intelligence"
      ? "user_global"
      : "bot_private")
  );
}

function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return TIMESTAMP.format(date);
}

function clip(content: string, max = 72) {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export interface MemoryInspectorProps {
  memory: MemoryRecord;
  botName: string;
  memories: readonly MemoryRecord[];
  onSelectMemory?: (id: string) => void;
  onDeleted?: () => void;
}

/**
 * Second-layer inspector for a single memory, rendered inside `DetailPanel`
 * (right split pane on desktop, sheet on narrow viewports).
 */
export function MemoryInspector({
  memory,
  botName,
  memories,
  onSelectMemory,
  onDeleted,
}: MemoryInspectorProps) {
  const id = useId();
  const [draft, setDraft] = useState(memory.content);
  const save = useMutation(updateMemoryMutationOptions(queryClient));
  const forget = useMutation(deleteMemoryMutationOptions(queryClient));
  const { confirm, dialog } = useConfirm();

  useEffect(() => {
    setDraft(memory.content);
  }, [memory.content]);

  const update = (input: MemoryChange) => save.mutate({ id: memory.id, input });

  const heldByIntelligence = memory.formedBy === "intelligence";
  const isAppSourced = Boolean(memory.sourceId || memory.sourceRef);
  const canToggleScope =
    !heldByIntelligence && !isAppSourced && Boolean(memory.formedByBotId);
  const scope = effectiveScope(memory);
  const kind: MemoryKind = memory.kind ?? "semantic";
  const isPinned = Boolean(memory.pinned);
  const isStandingRule = isPinned && kind === "procedural";
  const unreviewed = !heldByIntelligence && memory.reviewState === "unreviewed";
  const isSuperseded =
    Boolean(memory.supersededBy) || memory.isActive === false;
  const isDirty = draft.trim() !== memory.content.trim();

  const supersedingMemory = memory.supersededBy
    ? memories.find((entry) => entry.id === memory.supersededBy)
    : undefined;
  const supersededMemories = memories.filter(
    (entry) => entry.supersededBy === memory.id,
  );

  const SourceIcon = heldByIntelligence
    ? IconDatabase
    : memory.formedBy === "bot"
      ? IconRobot
      : IconUser;

  const formedByLabel = heldByIntelligence
    ? "Backend"
    : memory.formedBy === "bot"
      ? botName
      : memory.formedBy === "import"
        ? "App source"
        : "You";

  const reviewLabel = heldByIntelligence
    ? "External"
    : memory.reviewState === "unreviewed"
      ? "Needs review"
      : memory.reviewState === "edited"
        ? "Edited"
        : "Verified";

  const reviewTone = heldByIntelligence
    ? "neutral"
    : memory.reviewState === "unreviewed"
      ? "warning"
      : "success";

  const error = save.error ?? forget.error;

  const handleSaveContent = () => {
    const trimmed = draft.trim();
    if (!trimmed || !isDirty) return;
    update({ content: trimmed });
  };

  const handleForget = async () => {
    if (
      await confirm({
        title: "Forget this memory?",
        description: `“${clip(memory.content, 60)}”`,
        confirmLabel: "Forget Memory",
      })
    ) {
      forget.mutate(memory.id, {
        onSuccess: () => onDeleted?.(),
      });
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        {/* Status pills header */}
        <div className="flex flex-wrap items-center gap-1.5">
          {isStandingRule ? (
            <Pill tone="accent">
              <IconPinFilled aria-hidden="true" className="size-3" />
              Standing rule
            </Pill>
          ) : isPinned ? (
            <Pill tone="neutral">
              <IconPinFilled aria-hidden="true" className="size-3" />
              Pinned
            </Pill>
          ) : null}
          <Pill dot={!heldByIntelligence} tone={reviewTone}>
            {reviewLabel}
          </Pill>
          {!heldByIntelligence && !memory.enabled ? (
            <Pill tone="neutral">Paused</Pill>
          ) : null}
          {isSuperseded ? <Pill tone="neutral">Superseded</Pill> : null}
        </div>

        {/* Unreviewed verification callout */}
        {unreviewed ? (
          <Notice
            action={
              <Button
                disabled={save.isPending}
                onClick={() => update({ reviewState: "confirmed" })}
                size="sm"
                type="button"
                variant="secondary"
              >
                <IconCheck aria-hidden="true" className="size-3.5" />
                Verify
              </Button>
            }
            tone="warning"
          >
            Held back from recall until verified.
          </Notice>
        ) : null}

        {/* Full unwrapped editable content */}
        <Field>
          <FieldLabel htmlFor={`${id}-content`}>Content</FieldLabel>
          <Textarea
            className="min-h-32 resize-y whitespace-pre-wrap text-sm leading-relaxed"
            id={`${id}-content`}
            maxLength={6000}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                handleSaveContent();
              }
            }}
            value={draft}
          />
          {isDirty ? (
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                disabled={save.isPending}
                onClick={() => setDraft(memory.content)}
                size="sm"
                type="button"
                variant="outline"
              >
                Discard
              </Button>
              <Button
                disabled={save.isPending || !draft.trim()}
                onClick={handleSaveContent}
                size="sm"
                type="button"
              >
                Save changes
              </Button>
            </div>
          ) : null}
        </Field>

        {error ? <Notice tone="error">{error.message}</Notice> : null}

        <Separator />

        {/* Controls */}
        <div className="space-y-3.5">
          <div className="flex items-center justify-between gap-3">
            <label
              className="font-medium text-[13px] text-foreground"
              htmlFor={`${id}-enabled`}
            >
              Enabled
            </label>
            <Switch
              checked={memory.enabled}
              disabled={heldByIntelligence || save.isPending}
              id={`${id}-enabled`}
              onCheckedChange={(enabled) => update({ enabled })}
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1">
              <label
                className="font-medium text-[13px] text-foreground"
                htmlFor={`${id}-pinned`}
              >
                Pinned
              </label>
              <InfoTip label="About pinned memories">
                Pinned procedural memories are treated as high-priority standing
                rules.
              </InfoTip>
            </div>
            <Switch
              checked={isPinned}
              disabled={heldByIntelligence || isAppSourced || save.isPending}
              id={`${id}-pinned`}
              onCheckedChange={(pinned) => update({ pinned })}
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-1">
              <label
                className="font-medium text-[13px] text-foreground"
                htmlFor={`${id}-kind`}
              >
                Kind
              </label>
              <InfoTip label="About memory kinds">
                Semantic for facts and preferences, Procedural for standing
                rules, Episodic for events and notes.
              </InfoTip>
            </div>
            <Select
              disabled={heldByIntelligence || save.isPending}
              items={KIND_OPTIONS}
              onValueChange={(next) => {
                if (next) update({ kind: next as MemoryKind });
              }}
              value={kind}
            >
              <SelectTrigger className="h-8 w-36 text-xs" id={`${id}-kind`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KIND_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between gap-3">
            <label
              className="font-medium text-[13px] text-foreground"
              htmlFor={`${id}-scope`}
            >
              Scope
            </label>
            {canToggleScope ? (
              <Select
                disabled={save.isPending}
                items={[
                  { value: "user_global", label: "All Bots" },
                  { value: "bot_private", label: `Just ${botName}` },
                ]}
                onValueChange={(next) => {
                  if (next) update({ scope: next as MemoryScope });
                }}
                value={scope}
              >
                <SelectTrigger className="h-8 w-40 text-xs" id={`${id}-scope`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="user_global">All Bots</SelectItem>
                  <SelectItem value="bot_private">Just {botName}</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              <span className="text-muted-foreground text-xs">
                {scope === "user_global" ? "All Bots" : `Just ${botName}`}
              </span>
            )}
          </div>
        </div>

        <Separator />

        {/* Provenance & source metadata */}
        <dl className="space-y-2.5 text-xs">
          <div className="flex items-start justify-between gap-3">
            <dt className="shrink-0 text-muted-foreground">Formed by</dt>
            <dd className="flex min-w-0 items-center gap-1.5 text-right font-medium text-foreground">
              <SourceIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
                stroke={1.75}
              />
              <span className="truncate">{formedByLabel}</span>
            </dd>
          </div>

          {memory.provenance ? (
            <div className="flex items-start justify-between gap-3">
              <dt className="shrink-0 text-muted-foreground">Provenance</dt>
              <dd className="min-w-0 break-words text-right text-foreground">
                {memory.provenance}
              </dd>
            </div>
          ) : null}

          {memory.sourceApp ? (
            <div className="flex items-start justify-between gap-3">
              <dt className="shrink-0 text-muted-foreground">Source app</dt>
              <dd className="min-w-0 truncate text-right text-foreground">
                {memory.sourceApp}
              </dd>
            </div>
          ) : null}

          {memory.sourceRef ? (
            <div className="flex items-start justify-between gap-3">
              <dt className="shrink-0 text-muted-foreground">Source ref</dt>
              <dd
                className="min-w-0 truncate font-mono text-[11px] text-foreground"
                title={memory.sourceRef}
              >
                {memory.sourceRef}
              </dd>
            </div>
          ) : null}

          {memory.sourceLink ? (
            <div className="flex items-start justify-between gap-3">
              <dt className="shrink-0 text-muted-foreground">Record</dt>
              <dd className="min-w-0 text-right">
                <a
                  className="inline-flex items-center gap-1 text-foreground underline underline-offset-4 hover:text-foreground/80"
                  href={memory.sourceLink}
                  rel="noreferrer"
                  target="_blank"
                >
                  Open source
                  <IconExternalLink aria-hidden="true" className="size-3" />
                </a>
              </dd>
            </div>
          ) : null}
        </dl>

        {/* Lineage */}
        {memory.supersededBy || supersededMemories.length > 0 ? (
          <>
            <Separator />
            <dl className="space-y-2.5 text-xs">
              {memory.supersededBy ? (
                <div className="space-y-1">
                  <dt className="text-muted-foreground">Superseded by</dt>
                  <dd>
                    {supersedingMemory && onSelectMemory ? (
                      <button
                        className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/60 bg-foreground/[0.03] px-2.5 py-2 text-left text-foreground transition-colors hover:bg-foreground/[0.06]"
                        onClick={() => onSelectMemory(supersedingMemory.id)}
                        type="button"
                      >
                        <span className="line-clamp-2 min-w-0 flex-1">
                          {supersedingMemory.content}
                        </span>
                        <IconArrowUpRight
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      </button>
                    ) : (
                      <span className="font-mono text-[11px] text-foreground">
                        {memory.supersededBy}
                      </span>
                    )}
                  </dd>
                </div>
              ) : null}

              {supersededMemories.length > 0 ? (
                <div className="space-y-1">
                  <dt className="text-muted-foreground">
                    Supersedes ({supersededMemories.length})
                  </dt>
                  <dd className="space-y-1">
                    {supersededMemories.map((older) =>
                      onSelectMemory ? (
                        <button
                          className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/60 bg-foreground/[0.03] px-2.5 py-1.5 text-left text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                          key={older.id}
                          onClick={() => onSelectMemory(older.id)}
                          type="button"
                        >
                          <span className="truncate">
                            {clip(older.content)}
                          </span>
                          <IconArrowUpRight
                            aria-hidden="true"
                            className="size-3 shrink-0"
                          />
                        </button>
                      ) : (
                        <div
                          className="truncate text-muted-foreground"
                          key={older.id}
                        >
                          {clip(older.content)}
                        </div>
                      ),
                    )}
                  </dd>
                </div>
              ) : null}
            </dl>
          </>
        ) : null}

        <Separator />

        {/* Timestamps */}
        <dl className="space-y-2 text-xs tabular-nums">
          <div className="flex items-center justify-between gap-3">
            <dt className="text-muted-foreground">Created</dt>
            <dd className="text-foreground">
              {formatTimestamp(memory.createdAt)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-muted-foreground">Updated</dt>
            <dd className="text-foreground">
              {formatTimestamp(memory.updatedAt)}
            </dd>
          </div>
          {memory.observedAt ? (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">Observed</dt>
              <dd className="text-foreground">
                {formatTimestamp(memory.observedAt)}
              </dd>
            </div>
          ) : null}
        </dl>
      </div>

      {/* Footer actions */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-border/50 border-t px-4 py-3">
        <Button
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          disabled={forget.isPending}
          onClick={() => void handleForget()}
          size="sm"
          type="button"
          variant="ghost"
        >
          <IconTrash aria-hidden="true" className="size-3.5" />
          Forget
        </Button>
        {unreviewed ? (
          <Button
            disabled={save.isPending}
            onClick={() => update({ reviewState: "confirmed" })}
            size="sm"
            type="button"
          >
            <IconCheck aria-hidden="true" className="size-3.5" />
            Verify
          </Button>
        ) : null}
      </div>
      {dialog}
    </div>
  );
}
