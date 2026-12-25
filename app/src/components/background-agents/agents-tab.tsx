import {
  IconArrowUpRight,
  IconChevronDown,
  IconDots,
  IconKey,
  IconPlus,
  IconSettings,
  IconTerminal2,
  IconTrash,
} from "@tabler/icons-react";
import { Fragment, useMemo, useState } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  type BackgroundAgent,
  type BackgroundAgentManifest,
  BUILTIN_BACKGROUND_AGENT_MANIFESTS,
  type DetectedLocalAgent,
  driverTransportLabel,
} from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import {
  AgentMarkPlate,
  agentDetailLine,
  agentStatusPresentation,
  BgStatusDot,
  BgStatusPill,
  inferMarkForAgent,
  TransportChip,
} from "./bg-parts";
import { BotGrantsPopover, type GrantableBot } from "./bot-grants-popover";
import { DetectedLocalBanner } from "./detected-local-banner";

export type LocalityFilter = "all" | "local" | "remote" | "running";

export interface AgentProbeFeedback {
  tone: "testing" | "ok" | "warn" | "err";
  text: string;
}

export interface AgentsTabProps {
  agents: readonly BackgroundAgent[];
  detected: readonly DetectedLocalAgent[];
  bots: readonly GrantableBot[];
  searchQuery: string;
  localityFilter: LocalityFilter;
  onLocalityFilterChange: (next: LocalityFilter) => void;
  onResetFilters: () => void;
  probeFeedback: Record<string, AgentProbeFeedback | undefined>;
  rescanningLocal?: boolean;
  enablingLocalIds?: ReadonlySet<string>;
  enablingAllLocal?: boolean;
  busyGrantKey?: string | null;
  onRescanLocal: () => void;
  onEnableLocalOne: (binary: DetectedLocalAgent) => void;
  onEnableLocalAllReady: (binaries: DetectedLocalAgent[]) => void;
  onOpenAddSheet: () => void;
  onSetupTemplate?: (manifest: BackgroundAgentManifest) => void;
  onJumpToRuns: () => void;
  onTestAgent: (agent: BackgroundAgent) => void;
  onTogglePause: (agent: BackgroundAgent) => void;
  onConfigureAgent: (agent: BackgroundAgent) => void;
  onRotateToken: (agent: BackgroundAgent) => void;
  onDeleteAgent: (agent: BackgroundAgent) => void;
  onToggleBotGrant: (agentId: string, botId: string, granted: boolean) => void;
}

const LOCALITY_FILTERS: readonly { id: LocalityFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "local", label: "Local CLI · ACP" },
  { id: "remote", label: "Remote Gateway" },
  { id: "running", label: "Active now" },
];

const FEATURED_TEMPLATE_IDS = [
  "codex",
  "claude-code",
  "antigravity",
  "pi",
  "hermes",
  "openclaw",
] as const;

function templateLocalityLabel(manifest: BackgroundAgentManifest): string {
  if (manifest.locality === "remote_http") return "Remote";
  if (manifest.locality === "hybrid") return "Local · Remote";
  return "Local CLI";
}

export function AgentsTab({
  agents,
  detected,
  bots,
  searchQuery,
  localityFilter,
  onLocalityFilterChange,
  onResetFilters,
  probeFeedback,
  rescanningLocal = false,
  enablingLocalIds,
  enablingAllLocal = false,
  busyGrantKey = null,
  onRescanLocal,
  onEnableLocalOne,
  onEnableLocalAllReady,
  onOpenAddSheet,
  onSetupTemplate,
  onJumpToRuns,
  onTestAgent,
  onTogglePause,
  onConfigureAgent,
  onRotateToken,
  onDeleteAgent,
  onToggleBotGrant,
}: AgentsTabProps) {
  const [showMoreTemplates, setShowMoreTemplates] = useState(false);
  const q = searchQuery.trim().toLowerCase();

  const { featuredTemplates, extraTemplates } = useMemo(() => {
    const connectedManifestIds = new Set(
      agents.map((a) => a.manifestId).filter((id): id is string => Boolean(id)),
    );
    const byId = new Map(
      BUILTIN_BACKGROUND_AGENT_MANIFESTS.map((m) => [m.id, m]),
    );
    const featured: BackgroundAgentManifest[] = [];
    const featuredSet = new Set<string>();
    for (const id of FEATURED_TEMPLATE_IDS) {
      const m = byId.get(id);
      if (m && !connectedManifestIds.has(m.id)) {
        featured.push(m);
        featuredSet.add(id);
      }
    }
    const extra = BUILTIN_BACKGROUND_AGENT_MANIFESTS.filter(
      (m) => !featuredSet.has(m.id) && !connectedManifestIds.has(m.id),
    );
    return { featuredTemplates: featured, extraTemplates: extra };
  }, [agents]);

  const visibleTemplates = showMoreTemplates
    ? [...featuredTemplates, ...extraTemplates]
    : featuredTemplates;

  const filtered = agents.filter((agent) => {
    const isRemote = agent.executionLocality === "remote_http";
    const isRunning =
      agent.enabled && (agent.status === "busy" || (agent.activeRuns ?? 0) > 0);
    if (localityFilter === "local" && isRemote) return false;
    if (localityFilter === "remote" && !isRemote) return false;
    if (localityFilter === "running" && !isRunning) return false;
    if (q) {
      const botNames = (agent.grantedBotIds ?? [])
        .map((id) => bots.find((b) => b.id === id)?.name ?? "")
        .join(" ");
      const haystack =
        `${agent.name} ${agent.slug} ${driverTransportLabel(agent.driver)} ${agentDetailLine(agent)} ${botNames}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  const showDiscoverBanner = localityFilter === "all" && !q;

  return (
    <div className="flex flex-col">
      {/* Locality filter pills */}
      <fieldset
        aria-label="Filter background agents"
        className="mt-3 flex flex-wrap items-center gap-1.5 border-0 p-0"
      >
        {LOCALITY_FILTERS.map((chip) => {
          const active = localityFilter === chip.id;
          return (
            <button
              aria-pressed={active}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center rounded-full border px-3 font-medium text-[12px] outline-none transition-colors duration-fast ease-out focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
                active
                  ? "border-transparent bg-primary text-primary-foreground"
                  : "border-hairline bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] text-muted-foreground hover:bg-surface-hover hover:text-foreground",
              )}
              key={chip.id}
              onClick={() => onLocalityFilterChange(chip.id)}
              type="button"
            >
              {chip.label}
            </button>
          );
        })}
      </fieldset>

      {/* Collapsible auto-discovery banner */}
      {showDiscoverBanner ? (
        <DetectedLocalBanner
          detected={detected}
          enablingAll={enablingAllLocal}
          enablingIds={enablingLocalIds}
          onEnableAllReady={onEnableLocalAllReady}
          onEnableOne={onEnableLocalOne}
          onRescan={onRescanLocal}
          rescanning={rescanningLocal}
        />
      ) : null}

      {/* Quick Start Templates strip */}
      {showDiscoverBanner && featuredTemplates.length > 0 ? (
        <PageSection
          action={
            extraTemplates.length > 0 ? (
              <Button
                aria-expanded={showMoreTemplates}
                className="text-muted-foreground hover:text-foreground"
                onClick={() => setShowMoreTemplates((was) => !was)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {showMoreTemplates
                  ? "Fewer templates"
                  : `More templates (${extraTemplates.length})`}
                <IconChevronDown
                  aria-hidden
                  className={cn(
                    "size-3.5 transition-transform duration-fast",
                    showMoreTemplates && "rotate-180",
                  )}
                  stroke={1.75}
                />
              </Button>
            ) : null
          }
          className="mt-5"
          info="One-click starter templates powered by built-in agent manifests."
          title="Quick start templates"
        >
          <div
            className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3"
            data-slot="quick-start-templates"
          >
            {visibleTemplates.map((manifest) => (
              <div
                className="flex min-w-0 items-center gap-2.5 rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_97%,var(--background))] px-3 py-2.5"
                data-template-id={manifest.id}
                key={manifest.id}
              >
                <AgentMarkPlate
                  mark={inferMarkForAgent({
                    mark: manifest.mark,
                    manifestId: manifest.id,
                    driver: manifest.driver,
                  })}
                  name={manifest.name}
                  size="sm"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate font-semibold text-[13px] text-foreground">
                      {manifest.name}
                    </span>
                    <TransportChip>
                      {templateLocalityLabel(manifest)}
                    </TransportChip>
                  </div>
                  <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
                    {manifest.description}
                  </p>
                </div>
                <Button
                  className="shrink-0"
                  onClick={() =>
                    onSetupTemplate
                      ? onSetupTemplate(manifest)
                      : onOpenAddSheet()
                  }
                  size="sm"
                  type="button"
                  variant="secondary"
                >
                  Set up
                </Button>
              </div>
            ))}
          </div>
        </PageSection>
      ) : null}

      {/* Connected workers */}
      <PageSection
        action={
          agents.length > 0 ? (
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {filtered.length === agents.length
                ? `${agents.length}`
                : `${filtered.length} of ${agents.length}`}
            </span>
          ) : null
        }
        className="mt-6"
        info="Click any Bot pill on a row to toggle which Bots can delegate to that worker."
        title="Connected workers"
      >
        {agents.length === 0 ? (
          <PageEmpty
            action={
              <Button
                onClick={onOpenAddSheet}
                size="sm"
                type="button"
                variant="default"
              >
                <IconPlus className="size-3.5" stroke={2} />
                Add background agent
              </Button>
            }
            icon={IconTerminal2}
            title="No background agents connected yet"
          >
            Connect a local CLI or remote gateway so your Bots can delegate
            long-running work.
          </PageEmpty>
        ) : filtered.length === 0 ? (
          <PageEmpty
            action={
              <Button
                onClick={onResetFilters}
                size="sm"
                type="button"
                variant="secondary"
              >
                Reset filters
              </Button>
            }
            icon={IconTerminal2}
            title="No matching background agents"
          >
            Clear your search or filter to see all workers.
          </PageEmpty>
        ) : (
          <PageRows>
            {filtered.map((agent, idx) => {
              const status = agentStatusPresentation(agent);
              const feedback = probeFeedback[agent.id];
              const isPaused = !agent.enabled || agent.status === "paused";
              const busyBotId = busyGrantKey?.startsWith(`${agent.id}:`)
                ? busyGrantKey.slice(agent.id.length + 1)
                : null;

              return (
                <Fragment key={agent.id}>
                  {idx > 0 ? <Separator className="ml-[60px]" /> : null}
                  <div
                    className="flex flex-wrap items-center gap-3 px-3.5 py-2.5 transition-colors duration-fast hover:bg-surface-hover sm:flex-nowrap"
                    data-agent-row={agent.id}
                  >
                    <AgentMarkPlate
                      mark={inferMarkForAgent(agent)}
                      name={agent.name}
                      size="md"
                    />

                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[13.5px] tracking-[-0.008em] text-foreground">
                          {agent.name}
                        </span>
                        <TransportChip>
                          {driverTransportLabel(agent.driver)}
                        </TransportChip>
                        <BgStatusPill
                          dot
                          pulse={status.pulse}
                          tone={status.tone}
                        >
                          {status.label}
                        </BgStatusPill>
                      </div>

                      <p className="truncate text-[12px] text-muted-foreground">
                        {agentDetailLine(agent)}
                      </p>

                      {agent.liveRun ? (
                        <button
                          className="mt-0.5 inline-flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left font-medium text-[12px] text-[color-mix(in_oklab,var(--ring)_76%,var(--foreground))] outline-none hover:underline focus-visible:ring-[2px] focus-visible:ring-(--focus-ring) dark:text-[color-mix(in_oklab,var(--ring)_78%,white)]"
                          onClick={onJumpToRuns}
                          type="button"
                        >
                          <BgStatusDot pulse tone={agent.liveRun.tone} />
                          <span className="truncate">
                            {agent.liveRun.label}
                          </span>
                          <IconArrowUpRight
                            aria-hidden
                            className="size-3 shrink-0"
                            stroke={2}
                          />
                        </button>
                      ) : null}

                      {feedback ? (
                        <div
                          className={cn(
                            "mt-1.5 flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] leading-[1.4]",
                            feedback.tone === "ok" &&
                              "bg-[color-mix(in_oklab,var(--success)_12%,var(--card))] text-[color-mix(in_oklab,var(--success)_74%,var(--foreground))] dark:text-success",
                            feedback.tone === "warn" &&
                              "bg-[color-mix(in_oklab,var(--warning)_13%,var(--card))] text-[color-mix(in_oklab,var(--warning)_66%,var(--foreground))] dark:text-warning",
                            feedback.tone === "err" &&
                              "bg-[color-mix(in_oklab,var(--destructive)_11%,var(--card))] text-destructive",
                            feedback.tone === "testing" &&
                              "bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] text-muted-foreground",
                          )}
                          role={feedback.tone === "err" ? "alert" : "status"}
                        >
                          <BgStatusDot
                            pulse={feedback.tone === "testing"}
                            tone={
                              feedback.tone === "ok"
                                ? "success"
                                : feedback.tone === "warn"
                                  ? "warning"
                                  : feedback.tone === "err"
                                    ? "danger"
                                    : "accent"
                            }
                          />
                          <span className="min-w-0 break-words">
                            {feedback.text}
                          </span>
                        </div>
                      ) : null}
                    </div>

                    <div className="flex w-full shrink-0 flex-wrap items-center justify-end gap-1.5 sm:w-auto sm:flex-nowrap">
                      <BotGrantsPopover
                        agentId={agent.id}
                        agentName={agent.name}
                        bots={bots}
                        busyBotId={busyBotId}
                        grantedBotIds={agent.grantedBotIds ?? []}
                        onToggleGrant={(botId, granted) =>
                          onToggleBotGrant(agent.id, botId, granted)
                        }
                      />

                      <Button
                        disabled={feedback?.tone === "testing"}
                        onClick={() => onTestAgent(agent)}
                        size="sm"
                        type="button"
                        variant="secondary"
                      >
                        {feedback?.tone === "testing" ? "Testing…" : "Test"}
                      </Button>

                      <Button
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() => onTogglePause(agent)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        {isPaused ? "Resume" : "Pause"}
                      </Button>

                      <Button
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() => onConfigureAgent(agent)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        Configure
                      </Button>

                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              aria-label={`More actions for ${agent.name}`}
                              size="icon-sm"
                              type="button"
                              variant="ghost"
                            >
                              <IconDots className="size-4" stroke={1.75} />
                            </Button>
                          }
                        />
                        <DropdownMenuContent align="end" className="w-52">
                          <DropdownMenuGroup>
                            <DropdownMenuItem
                              onClick={() => onConfigureAgent(agent)}
                            >
                              <IconSettings className="size-4" stroke={1.75} />
                              Configure &amp; grants
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => onRotateToken(agent)}
                            >
                              <IconKey className="size-4" stroke={1.75} />
                              Rotate callback token
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                          <DropdownMenuSeparator />
                          <DropdownMenuGroup>
                            <DropdownMenuItem
                              onClick={() => onDeleteAgent(agent)}
                              variant="destructive"
                            >
                              <IconTrash className="size-4" stroke={1.75} />
                              Disconnect {agent.name}
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                </Fragment>
              );
            })}
          </PageRows>
        )}
      </PageSection>
    </div>
  );
}
