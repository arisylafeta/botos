import {
  IconArrowUpRight,
  IconChevronDown,
  IconPlus,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useMemo, useState } from "react";
import { LIQUID_FOCUS } from "@/components/bots/liquid";
import { SurfaceCard } from "@/components/layout/page-parts";
import { GlassSwitch, InfoTip } from "@/components/liquid";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/toast";
import {
  type BackgroundAgent,
  type BackgroundAgentSession,
  type BotGrantPolicy,
  backgroundAgentSessionsQueryOptions,
  backgroundAgentsQueryOptions,
  botBackgroundAgentsQueryOptions,
  isActiveBackgroundSession,
  useToggleBotBackgroundAgentGrant,
} from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import {
  AgentMarkPlate,
  BgStatusDot,
  formatCostUsd,
  inferMarkForAgent,
} from "./bg-parts";

const SECTION_LABEL = "font-medium text-[12px] text-muted-foreground";
const SECTION_LINK = cn(
  LIQUID_FOCUS,
  "inline-flex items-center gap-0.5 rounded-sm font-medium text-[12px] text-muted-foreground transition-colors hover:text-foreground",
);

export interface BotBackgroundAgentsViewProps {
  agentId: string;
  allAgents: readonly BackgroundAgent[];
  grantedAgentIds: ReadonlySet<string>;
  policiesByAgentId: Record<string, BotGrantPolicy | undefined>;
  activeSessions: readonly BackgroundAgentSession[];
  maxWakeups?: number;
  maxDepth?: number;
  busyAgentId?: string | null;
  onToggleGrant: (backgroundAgentId: string, granted: boolean) => void;
  onTogglePolicy: (backgroundAgentId: string, next: BotGrantPolicy) => void;
}

export function buildInjectedRosterXml(
  grantedAgents: readonly BackgroundAgent[],
  activeSessions: readonly BackgroundAgentSession[],
): string {
  const lines: string[] = ["<background_agents>"];
  if (grantedAgents.length === 0) {
    lines.push("<!-- No Background Agents granted to this Bot -->");
  } else {
    for (const agent of grantedAgents) {
      const locality =
        agent.executionLocality === "remote_http" ? "remote" : "local";
      lines.push(`- ${agent.name} [${agent.status} · ${locality}]`);
    }
  }
  if (activeSessions.length > 0) {
    lines.push("");
    lines.push("Active sessions:");
    for (const s of activeSessions) {
      const ref = s.worktreeBranch ?? s.workspacePath ?? s.driver;
      lines.push(
        `- ${s.id} | ${s.backgroundAgentName} | ${ref} | ${formatCostUsd(s.totalCostUsdMicros)}`,
      );
    }
  }
  lines.push("</background_agents>");
  return lines.join("\n");
}

/**
 * Presentational `BackgroundAgentsSection` inside the Bot right sidebar (`AgentProfile`), placed
 * directly under `Apps`. Shows per-agent grant switches, autonomy pills, Loop budget bar, and an
 * expandable `<background_agents>` injected XML roster preview.
 */
export function BotBackgroundAgentsView({
  allAgents,
  grantedAgentIds,
  policiesByAgentId,
  activeSessions,
  maxWakeups = 10,
  maxDepth = 3,
  busyAgentId = null,
  onToggleGrant,
  onTogglePolicy,
}: BotBackgroundAgentsViewProps) {
  const [rosterOpen, setRosterOpen] = useState(false);

  const visibleAgents = allAgents.slice(0, 6);
  const grantedAgents = useMemo(
    () => allAgents.filter((a) => grantedAgentIds.has(a.id)),
    [allAgents, grantedAgentIds],
  );

  const totalWakeups = useMemo(
    () => activeSessions.reduce((acc, s) => acc + (s.wakeupCount ?? 0), 0),
    [activeSessions],
  );
  const clampedWakeupPct = Math.min(
    100,
    Math.round((totalWakeups / Math.max(1, maxWakeups)) * 100),
  );

  const xmlPreview = useMemo(
    () => buildInjectedRosterXml(grantedAgents, activeSessions),
    [grantedAgents, activeSessions],
  );

  return (
    <section
      className="flex flex-col gap-2"
      data-slot="bot-background-agents-section"
    >
      <div className="flex h-6 items-center justify-between gap-2">
        <h2 className={SECTION_LABEL}>Background Agents</h2>
        <Link className={SECTION_LINK} to="/background-agents">
          Manage
          <IconArrowUpRight aria-hidden className="size-3" stroke={2} />
        </Link>
      </div>

      {visibleAgents.length > 0 ? (
        <SurfaceCard className="overflow-hidden border border-border bg-card/[0.97] bg-none p-0 shadow-xs backdrop-blur-none">
          {visibleAgents.map((agent, idx) => {
            const granted = grantedAgentIds.has(agent.id);
            const policy = policiesByAgentId[agent.id] ?? "ask";
            const busy = busyAgentId === agent.id;
            const dotTone =
              agent.status === "busy" || (agent.activeRuns ?? 0) > 0
                ? "accent"
                : agent.status === "online"
                  ? "success"
                  : agent.status === "needs_auth"
                    ? "warning"
                    : "neutral";

            return (
              <Fragment key={agent.id}>
                {idx > 0 ? <Separator className="mx-3 w-auto" /> : null}
                <div className="flex items-center gap-2.5 px-3 py-2.5">
                  <AgentMarkPlate
                    mark={inferMarkForAgent(agent)}
                    name={agent.name}
                    size="xs"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-[12.5px] text-foreground">
                        {agent.name}
                      </span>
                      <BgStatusDot
                        pulse={dotTone === "accent"}
                        tone={dotTone}
                      />
                    </div>
                    <div className="mt-1">
                      {granted ? (
                        <button
                          className={cn(
                            "inline-flex h-[22px] cursor-pointer items-center rounded-full border px-2 font-medium text-[10.5px] outline-none transition-colors duration-fast focus-visible:ring-[2px] focus-visible:ring-(--focus-ring)",
                            policy === "auto"
                              ? "border-ring/30 bg-[color-mix(in_oklab,var(--ring)_14%,transparent)] text-[color-mix(in_oklab,var(--ring)_76%,var(--foreground))] dark:text-[color-mix(in_oklab,var(--ring)_78%,white)]"
                              : "border-hairline bg-inset text-muted-foreground hover:border-foreground/15 hover:text-foreground",
                          )}
                          onClick={() =>
                            onTogglePolicy(
                              agent.id,
                              policy === "auto" ? "ask" : "auto",
                            )
                          }
                          title="Toggle dispatch autonomy policy"
                          type="button"
                        >
                          {policy === "auto"
                            ? "Autonomous"
                            : "Ask before dispatch"}
                        </button>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">
                          Not granted
                        </span>
                      )}
                    </div>
                  </div>

                  <GlassSwitch
                    aria-label={`Grant ${agent.name} to this Bot`}
                    checked={granted}
                    disabled={busy}
                    onCheckedChange={(next) => onToggleGrant(agent.id, next)}
                    size="sm"
                  />
                </div>
              </Fragment>
            );
          })}
        </SurfaceCard>
      ) : null}

      {/* Loop budget indicator + expandable <background_agents> XML roster preview */}
      {grantedAgents.length > 0 || activeSessions.length > 0 ? (
        <div
          className="liquid-inset rounded-[12px] px-3 py-2.5"
          data-slot="bot-loop-budget"
        >
          <div className="flex items-center justify-between gap-2 text-[11.5px]">
            <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
              Loop budget
              <InfoTip label="About loop budget">
                Limits autonomous wakeups and nested handoff depth for this Bot.
              </InfoTip>
            </span>
            <span className="font-mono text-[11px] tabular-nums text-foreground">
              {totalWakeups}/{maxWakeups} wakeups · depth ≤ {maxDepth}
            </span>
          </div>
          <div className="mt-1.5 h-[5px] overflow-hidden rounded-full bg-hairline">
            <div
              className="h-full rounded-full bg-ring transition-[width] duration-base ease-out"
              style={{ width: `${clampedWakeupPct}%` }}
            />
          </div>
          <button
            aria-expanded={rosterOpen}
            className="mt-2 flex h-6 w-full cursor-pointer items-center justify-between rounded-full px-1.5 font-medium text-[11px] text-muted-foreground outline-none transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:ring-[2px] focus-visible:ring-(--focus-ring)"
            onClick={() => setRosterOpen((was) => !was)}
            type="button"
          >
            <span>View injected &lt;background_agents&gt; roster</span>
            <IconChevronDown
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-fast",
                rosterOpen && "rotate-180",
              )}
              stroke={2}
            />
          </button>
          {rosterOpen ? (
            <pre
              className="mt-2 max-h-[170px] overflow-y-auto whitespace-pre-wrap break-words rounded-[10px] border border-hairline bg-background p-2.5 font-mono text-[10.5px] leading-[1.48] text-muted-foreground"
              data-slot="bot-roster-xml-preview"
            >
              {xmlPreview}
            </pre>
          ) : null}
        </div>
      ) : null}

      <Link
        className={cn(
          LIQUID_FOCUS,
          "inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-full border border-foreground/15 border-dashed text-[12px] font-medium text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-surface-hover hover:text-foreground",
        )}
        search={{ add: true }}
        to="/background-agents"
      >
        <IconPlus aria-hidden className="size-3.5" stroke={2} />
        <span>Connect background agent</span>
      </Link>
    </section>
  );
}

/**
 * Live `BackgroundAgentsSection` wired into `AgentProfile` right below `AppsSection`.
 */
export function BackgroundAgentsSection({ agentId }: { agentId: string }) {
  const allAgentsQuery = useQuery(backgroundAgentsQueryOptions());
  const botGrantsQuery = useQuery(botBackgroundAgentsQueryOptions(agentId));
  const sessionsQuery = useQuery(
    backgroundAgentSessionsQueryOptions({ botId: agentId }),
  );
  const toggleGrant = useToggleBotBackgroundAgentGrant();

  const [policiesByAgentId, setPoliciesByAgentId] = useState<
    Record<string, BotGrantPolicy>
  >({});

  const allAgents = allAgentsQuery.data?.agents ?? [];
  const grantedIds = useMemo(
    () => new Set((botGrantsQuery.data ?? []).map((a) => a.id)),
    [botGrantsQuery.data],
  );
  const activeSessions = useMemo(
    () =>
      (sessionsQuery.data?.sessions ?? []).filter((s) =>
        isActiveBackgroundSession(s),
      ),
    [sessionsQuery.data?.sessions],
  );

  const handleToggleGrant = (backgroundAgentId: string, granted: boolean) => {
    const policy = policiesByAgentId[backgroundAgentId] ?? "ask";
    toggleGrant.mutate(
      { backgroundAgentId, botId: agentId, granted, policy },
      {
        onError: (err) =>
          toast.add({
            title:
              err instanceof Error
                ? err.message
                : "Couldn't update Background Agent grant.",
            type: "error",
          }),
      },
    );
  };

  const handleTogglePolicy = (
    backgroundAgentId: string,
    next: BotGrantPolicy,
  ) => {
    setPoliciesByAgentId((prev) => ({ ...prev, [backgroundAgentId]: next }));
    if (grantedIds.has(backgroundAgentId)) {
      toggleGrant.mutate(
        { backgroundAgentId, botId: agentId, granted: true, policy: next },
        {
          onError: () => {
            // Keep optimistic toggle visible if endpoint doesn't yet persist policy separately.
          },
        },
      );
    }
  };

  return (
    <BotBackgroundAgentsView
      activeSessions={activeSessions}
      agentId={agentId}
      allAgents={allAgents}
      busyAgentId={
        toggleGrant.isPending
          ? (toggleGrant.variables?.backgroundAgentId ?? null)
          : null
      }
      grantedAgentIds={grantedIds}
      onToggleGrant={handleToggleGrant}
      onTogglePolicy={handleTogglePolicy}
      policiesByAgentId={policiesByAgentId}
    />
  );
}
