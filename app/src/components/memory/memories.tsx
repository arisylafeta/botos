import {
  IconBrain,
  IconDatabase,
  IconDots,
  IconPinFilled,
  IconPlus,
  IconRobot,
  IconUser,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useId, useMemo, useState } from "react";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import {
  InfoTip,
  Notice,
  Pill,
  PrimaryButton,
  SearchField,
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
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemTitle,
} from "@/components/ui/item";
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
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  createMemoryMutationOptions,
  deleteMemoryMutationOptions,
  type MemoryChange,
  type MemoryKind,
  type MemoryRecord,
  type MemoryScope,
  memoriesQueryOptions,
  memorySourcesQueryOptions,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { MemorySources } from "./sources";

type MemoryTab = "all" | "standing_rules" | "needs_review" | "sources";
type MemorySort = "newest" | "updated" | "pinned";

/**
 * A fact the person tells their Bots directly, with optional Standing rule toggle and scope.
 */
export function RememberFact() {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState("");
  const [standingRule, setStandingRule] = useState(false);
  const [scope, setScope] = useState<MemoryScope>("user_global");
  const formId = useId();
  const remember = useMutation(createMemoryMutationOptions(queryClient));

  return (
    <>
      <PrimaryButton
        className="shrink-0 font-medium"
        icon={<IconPlus aria-hidden="true" />}
        iconPosition="start"
        onClick={() => {
          setContent("");
          setStandingRule(false);
          setScope("user_global");
          remember.reset();
          setOpen(true);
        }}
        size="sm"
      >
        Remember a fact
      </PrimaryButton>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remember a fact</DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4 flex flex-col gap-4">
            <form
              className="flex flex-col gap-4"
              id={formId}
              onSubmit={(event) => {
                event.preventDefault();
                remember.mutate(
                  {
                    content,
                    scope,
                    ...(standingRule
                      ? { pinned: true, kind: "procedural" as const }
                      : {}),
                  },
                  {
                    onSuccess: () => {
                      setContent("");
                      setStandingRule(false);
                      setScope("user_global");
                      setOpen(false);
                    },
                  },
                );
              }}
            >
              <Field>
                <FieldLabel htmlFor={`${formId}-content`}>Fact</FieldLabel>
                <Textarea
                  className="min-h-24"
                  id={`${formId}-content`}
                  maxLength={6000}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="I prefer meetings in the morning."
                  required
                  value={content}
                />
              </Field>

              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-1.5">
                  <label
                    className="font-medium text-sm text-foreground"
                    htmlFor={`${formId}-standing-rule`}
                  >
                    Standing rule
                  </label>
                  <InfoTip label="About standing rules">
                    Pins this as a high-priority procedural rule your Bots
                    always follow.
                  </InfoTip>
                </div>
                <Switch
                  checked={standingRule}
                  id={`${formId}-standing-rule`}
                  onCheckedChange={setStandingRule}
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <FieldLabel htmlFor={`${formId}-scope`}>Scope</FieldLabel>
                <Select
                  items={[
                    { value: "user_global", label: "All Bots" },
                    { value: "bot_private", label: "Private" },
                  ]}
                  onValueChange={(value) => {
                    if (value) setScope(value as MemoryScope);
                  }}
                  value={scope}
                >
                  <SelectTrigger className="w-40" id={`${formId}-scope`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="user_global">All Bots</SelectItem>
                    <SelectItem value="bot_private">Private</SelectItem>
                  </SelectContent>
                </Select>
              </div>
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
 * Full-width Memory workspace: segmented tabs (All | Standing rules | Needs review | Sources),
 * search, Bot/Kind/Sort filters, decluttered rows, and click-to-inspect.
 */
export function MemoryList({
  selectedMemoryId,
  onSelectMemory,
}: {
  selectedMemoryId?: string | null;
  onSelectMemory?: (id: string | null) => void;
} = {}) {
  const memories = useQuery(memoriesQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const sources = useQuery(memorySourcesQueryOptions());
  const { confirm, dialog } = useConfirm();

  const [tab, setTab] = useState<MemoryTab>("all");
  const [search, setSearch] = useState("");
  const [botFilter, setBotFilter] = useState("all");
  const [kindFilter, setKindFilter] = useState<"all" | MemoryKind>("all");
  const [sort, setSort] = useState<MemorySort>("newest");

  const botNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agents.data ?? []) map.set(agent.id, agent.name);
    return map;
  }, [agents.data]);

  const botName = (id: string | null) =>
    (id ? botNameById.get(id) : undefined) ?? "Bot";

  const all = memories.data ?? [];
  const standingCount = useMemo(
    () => all.filter(isStandingRuleMemory).length,
    [all],
  );
  const reviewCount = useMemo(
    () => all.filter(isNeedsReviewMemory).length,
    [all],
  );

  const filtered = useMemo(() => {
    if (tab === "sources") return [];
    const query = search.trim().toLowerCase();
    const list = all.filter((memory) => {
      if (tab === "standing_rules" && !isStandingRuleMemory(memory))
        return false;
      if (tab === "needs_review" && !isNeedsReviewMemory(memory)) return false;

      if (botFilter === "shared") {
        if (effectiveScope(memory) !== "user_global") return false;
      } else if (botFilter !== "all") {
        if (memory.formedByBotId !== botFilter) return false;
      }

      if (kindFilter !== "all" && (memory.kind ?? "semantic") !== kindFilter) {
        return false;
      }

      if (query) {
        const haystack = [
          memory.content,
          memory.provenance,
          memory.sourceApp,
          memory.sourceRef,
          memory.formedByBotId ? botNameById.get(memory.formedByBotId) : null,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }

      return true;
    });

    return [...list].sort((a, b) => {
      if (sort === "pinned") {
        const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
        if (pinDiff !== 0) return pinDiff;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      }
      if (sort === "updated") {
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      }
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
  }, [all, tab, botFilter, kindFilter, search, sort, botNameById]);

  const botOptions = useMemo(
    () => [
      { value: "all", label: "All Bots" },
      { value: "shared", label: "Shared" },
      ...(agents.data ?? []).map((agent) => ({
        value: agent.id,
        label: agent.name,
      })),
    ],
    [agents.data],
  );

  const hasActiveFilters =
    Boolean(search.trim()) || botFilter !== "all" || kindFilter !== "all";

  return (
    <div className="flex flex-col gap-3">
      {/* Full-width toolbar */}
      <div className="flex flex-col gap-2.5">
        <div className="flex max-w-full overflow-x-auto">
          <SegmentedTabs<MemoryTab>
            aria-label="Memory views"
            onValueChange={(next) => {
              setTab(next);
              if (next === "sources") onSelectMemory?.(null);
            }}
            options={[
              {
                value: "all",
                label: "All",
                count: memories.data ? all.length : undefined,
              },
              {
                value: "standing_rules",
                label: "Standing rules",
                count: memories.data ? standingCount : undefined,
              },
              {
                value: "needs_review",
                label: "Needs review",
                count: memories.data ? reviewCount : undefined,
              },
              {
                value: "sources",
                label: "Sources",
                count: sources.data ? sources.data.length : undefined,
              },
            ]}
            size="sm"
            value={tab}
          />
        </div>

        {tab !== "sources" ? (
          <div className="flex flex-wrap items-center gap-2">
            <SearchField
              aria-label="Search memories"
              className="min-w-48 flex-1"
              onValueChange={setSearch}
              placeholder="Search memories…"
              value={search}
            />
            <Select
              items={botOptions}
              onValueChange={(value) => setBotFilter(value ?? "all")}
              value={botFilter}
            >
              <SelectTrigger
                aria-label="Filter by Bot"
                className="h-9 w-36 text-xs max-md:h-11"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {botOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              items={[
                { value: "all", label: "All kinds" },
                { value: "semantic", label: "Semantic" },
                { value: "procedural", label: "Procedural" },
                { value: "episodic", label: "Episodic" },
              ]}
              onValueChange={(value) =>
                setKindFilter((value as "all" | MemoryKind) ?? "all")
              }
              value={kindFilter}
            >
              <SelectTrigger
                aria-label="Filter by kind"
                className="h-9 w-32 text-xs max-md:h-11"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All kinds</SelectItem>
                <SelectItem value="semantic">Semantic</SelectItem>
                <SelectItem value="procedural">Procedural</SelectItem>
                <SelectItem value="episodic">Episodic</SelectItem>
              </SelectContent>
            </Select>
            <Select
              items={[
                { value: "newest", label: "Newest" },
                { value: "updated", label: "Updated" },
                { value: "pinned", label: "Pinned" },
              ]}
              onValueChange={(value) =>
                setSort((value as MemorySort) ?? "newest")
              }
              value={sort}
            >
              <SelectTrigger
                aria-label="Sort memories"
                className="h-9 w-32 text-xs max-md:h-11"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="newest">Newest</SelectItem>
                <SelectItem value="updated">Updated</SelectItem>
                <SelectItem value="pinned">Pinned</SelectItem>
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>

      {/* Tab body */}
      {tab === "sources" ? (
        <MemorySources />
      ) : memories.isPending ? (
        <ShimmerGroup label="Loading memories">
          <Shimmer className="max-w-full" h={34} round w={264} />
          <GroupedListSkeleton media="none" nested />
        </ShimmerGroup>
      ) : memories.error ? (
        <Notice
          onRetry={() => void memories.refetch()}
          retrying={memories.isFetching}
        >
          {memories.error.message}
        </Notice>
      ) : all.length === 0 ? (
        <PageEmpty icon={IconBrain} title="No memories yet" />
      ) : (
        <PageRows className="liquid-fade-in mt-0">
          {filtered.length ? (
            filtered.map((memory, index) => (
              <Fragment key={memory.id}>
                {index > 0 ? <Separator /> : null}
                <MemoryRow
                  botName={botName(memory.formedByBotId)}
                  confirm={confirm}
                  memory={memory}
                  onDeleted={() => {
                    if (selectedMemoryId === memory.id) {
                      onSelectMemory?.(null);
                    }
                  }}
                  onSelect={() => onSelectMemory?.(memory.id)}
                  selected={selectedMemoryId === memory.id}
                />
              </Fragment>
            ))
          ) : (
            <PageEmpty
              action={
                hasActiveFilters ? (
                  <Button
                    onClick={() => {
                      setSearch("");
                      setBotFilter("all");
                      setKindFilter("all");
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Clear filters
                  </Button>
                ) : undefined
              }
              inline
            >
              {hasActiveFilters
                ? "No matching memories."
                : tab === "standing_rules"
                  ? "No standing rules yet."
                  : "Nothing needs review."}
            </PageEmpty>
          )}
        </PageRows>
      )}
      {dialog}
    </div>
  );
}

function effectiveScope(memory: MemoryRecord): MemoryScope {
  return (
    memory.scope ??
    (memory.formedBy === "person" || memory.formedBy === "intelligence"
      ? "user_global"
      : "bot_private")
  );
}

function isStandingRuleMemory(memory: MemoryRecord): boolean {
  return Boolean(memory.pinned) && memory.kind === "procedural";
}

function isNeedsReviewMemory(memory: MemoryRecord): boolean {
  return (
    memory.formedBy !== "intelligence" && memory.reviewState === "unreviewed"
  );
}

const SHORT_DATE = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

function formatShortDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return SHORT_DATE.format(date);
}

const KIND_LABEL: Record<MemoryKind, string> = {
  semantic: "Semantic",
  procedural: "Procedural",
  episodic: "Episodic",
};

/**
 * Decluttered memory row: crisp fact text, compact status/bot meta with `tabular-nums`,
 * enabled switch, and click-to-open `MemoryInspector`.
 */
function MemoryRow({
  memory,
  botName,
  confirm,
  selected,
  onSelect,
  onDeleted,
}: {
  memory: MemoryRecord;
  botName: string;
  confirm: UseConfirm["confirm"];
  selected: boolean;
  onSelect: () => void;
  onDeleted: () => void;
}) {
  const save = useMutation(updateMemoryMutationOptions(queryClient));
  const forget = useMutation(deleteMemoryMutationOptions(queryClient));
  const update = (input: MemoryChange) => save.mutate({ id: memory.id, input });

  const heldByIntelligence = memory.formedBy === "intelligence";
  const isPinned = Boolean(memory.pinned);
  const isStandingRule = isStandingRuleMemory(memory);
  const unreviewed = isNeedsReviewMemory(memory);
  const kind: MemoryKind = memory.kind ?? "semantic";

  const originLabel = heldByIntelligence
    ? "Backend"
    : memory.formedBy === "bot"
      ? botName
      : memory.provenance || "You";

  const metaParts = [
    originLabel,
    memory.sourceApp,
    kind !== "semantic" ? KIND_LABEL[kind] : null,
    !memory.enabled && !heldByIntelligence ? "Paused" : null,
    formatShortDate(memory.updatedAt),
  ].filter(Boolean);
  const meta = metaParts.join(" · ");

  const SourceIcon = heldByIntelligence
    ? IconDatabase
    : memory.formedBy === "bot"
      ? IconRobot
      : IconUser;
  const failure = save.error ?? forget.error;

  return (
    <Item
      className={cn(
        "flex-nowrap transition-colors hover:bg-foreground/[0.03]",
        selected && "bg-foreground/[0.05]",
      )}
      size="sm"
    >
      <ItemContent className="min-w-0 basis-0 gap-1">
        <button
          aria-pressed={selected}
          className="liquid-focus flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-sm text-left"
          onClick={onSelect}
          type="button"
        >
          <ItemTitle className="w-full" title={memory.content}>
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
        </button>
        {failure ? <FieldError>{failure.message}</FieldError> : null}
      </ItemContent>

      <ItemActions className="shrink-0 gap-2 self-center">
        {isStandingRule ? (
          <Pill className="max-sm:hidden" tone="accent">
            <IconPinFilled aria-hidden="true" className="size-3" />
            Standing rule
          </Pill>
        ) : isPinned ? (
          <Pill className="max-sm:hidden" tone="neutral">
            <IconPinFilled aria-hidden="true" className="size-3" />
            Pinned
          </Pill>
        ) : null}

        {unreviewed ? (
          <Pill dot tone="warning">
            Needs review
          </Pill>
        ) : null}

        {heldByIntelligence ? null : (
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
              <DropdownMenuItem onClick={onSelect}>Inspect</DropdownMenuItem>
              {unreviewed ? (
                <DropdownMenuItem
                  onClick={() => update({ reviewState: "confirmed" })}
                >
                  Verify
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
                  ) {
                    forget.mutate(memory.id, { onSuccess: onDeleted });
                  }
                }}
                variant="destructive"
              >
                Forget
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ItemActions>
    </Item>
  );
}

function clip(content: string) {
  const line = content.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}
