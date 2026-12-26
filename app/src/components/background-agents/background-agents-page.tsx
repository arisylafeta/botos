import {
  IconAlertTriangle,
  IconCopy,
  IconKey,
  IconPlus,
} from "@tabler/icons-react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { CAPABILITIES_SHELL_CLASS } from "@/components/connections/liquid-parts";
import { SurfaceCard } from "@/components/layout/page-parts";
import { PageShell } from "@/components/layout/page-shell";
import {
  Loading,
  SearchField,
  SegmentedTabs,
  ShimmerBar,
  useConfirm,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type BackgroundAgent,
  type BackgroundAgentManifest,
  type BackgroundAgentSession,
  backgroundAgentGrantsQueryOptions,
  backgroundAgentRegistryQueryOptions,
  backgroundAgentSessionsQueryOptions,
  backgroundAgentsQueryOptions,
  type CreateBackgroundAgentInput,
  type DetectedLocalAgent,
  type DriverProbeResult,
  detectedLocalBackgroundAgentsQueryOptions,
  isActiveBackgroundSession,
  isNeedsDecisionSession,
  type ProbeDraftInput,
  type SessionActionInput,
  slugifyAgentName,
  type UpdateBackgroundAgentInput,
  useBackgroundAgentSessionAction,
  useBackgroundAgentStream,
  useCreateBackgroundAgent,
  useDeleteBackgroundAgent,
  useDetectLocalBackgroundAgents,
  useImportBackgroundAgentRegistry,
  useProbeBackgroundAgent,
  useProbeDraftBackgroundAgent,
  useRotateBackgroundAgentToken,
  useToggleBotBackgroundAgentGrant,
  useUpdateBackgroundAgent,
} from "@/lib/background-agents";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  AddAgentSheet,
  type AddSheetTab,
  type CreatedAgentResult,
} from "./add-agent-sheet";
import {
  type AgentProbeFeedback,
  AgentsTab,
  type LocalityFilter,
} from "./agents-tab";
import { formatCostUsd } from "./bg-parts";
import type { GrantableBot } from "./bot-grants-popover";
import { ConfigureAgentSheet } from "./configure-agent-sheet";
import { MissionControlTab } from "./mission-control-tab";
import { RegistryTab } from "./registry-tab";

export type BackgroundAgentsSubTab = "agents" | "runs" | "registry";

export interface RotatedTokenBanner {
  agentId: string;
  agentName: string;
  token: string;
}

/**
 * Hydrates per-agent Bot grants and derives live session counts / active-run badges onto raw
 * `BackgroundAgent` DTOs returned by `GET /api/background-agents`.
 */
export function enrichBackgroundAgents(
  rawAgents: readonly BackgroundAgent[],
  grantsByAgentId: ReadonlyMap<string, readonly string[]>,
  sessions: readonly BackgroundAgentSession[],
  bots: readonly GrantableBot[],
): BackgroundAgent[] {
  const botNameById = new Map(bots.map((b) => [b.id, b.name]));
  return rawAgents.map((agent) => {
    const hydratedGrants =
      agent.grantedBotIds !== undefined
        ? agent.grantedBotIds
        : [...(grantsByAgentId.get(agent.id) ?? [])];

    const activeForAgent = sessions.filter(
      (s) =>
        s.backgroundAgentId === agent.id &&
        (isActiveBackgroundSession(s) || isNeedsDecisionSession(s)),
    );
    const activeRuns =
      agent.activeRuns !== undefined ? agent.activeRuns : activeForAgent.length;

    let liveRun = agent.liveRun;
    if (liveRun === undefined) {
      const top =
        activeForAgent.find((s) => isNeedsDecisionSession(s)) ??
        activeForAgent[0] ??
        null;
      if (top) {
        const needsDecision = isNeedsDecisionSession(top);
        const botName = top.botName ?? botNameById.get(top.botId) ?? null;
        const costLabel =
          top.totalCostUsdMicros > 0
            ? formatCostUsd(top.totalCostUsdMicros)
            : null;
        const suffix = needsDecision
          ? top.pendingDecision?.kind === "permission" ||
            top.pendingDecision?.kind === "exec_approval"
            ? "Needs approval"
            : "Needs reply"
          : costLabel;
        const label = [top.title || top.id, botName, suffix]
          .filter(Boolean)
          .join(" · ");
        const tone: "accent" | "warning" | "danger" =
          top.pendingDecision?.tone ?? (needsDecision ? "warning" : "accent");
        liveRun = {
          sessionId: top.id,
          label,
          tone,
        };
      } else {
        liveRun = null;
      }
    }

    return {
      ...agent,
      grantedBotIds: hydratedGrants,
      activeRuns,
      liveRun,
    };
  });
}

export interface BackgroundAgentsViewProps {
  agents: readonly BackgroundAgent[];
  detected: readonly DetectedLocalAgent[];
  detectScope?: "local_host" | "desktop_only";
  sessions: readonly BackgroundAgentSession[];
  manifests: readonly BackgroundAgentManifest[];
  bots: readonly GrantableBot[];
  edition?: "personal" | "team";
  initialTab?: BackgroundAgentsSubTab;
  initialAddOpen?: boolean;
  isLoading?: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  onTabChange?: (tab: BackgroundAgentsSubTab) => void;
  onAddOpenChange?: (open: boolean) => void;
  rotatedToken?: RotatedTokenBanner | null;
  onDismissRotatedToken?: () => void;
  probeFeedback?: Record<string, AgentProbeFeedback | undefined>;
  rescanningLocal?: boolean;
  enablingLocalIds?: ReadonlySet<string>;
  enablingAllLocal?: boolean;
  busyGrantKey?: string | null;
  busySessionId?: string | null;
  submittingCreate?: boolean;
  probingDraft?: boolean;
  savingConfig?: boolean;
  deletingConfig?: boolean;
  rotatingToken?: boolean;
  loadingUpstreamRegistry?: boolean;
  onRescanLocal: () => void;
  onEnableLocalOne: (binary: DetectedLocalAgent) => void;
  onEnableLocalAllReady: (binaries: DetectedLocalAgent[]) => void;
  onTestAgent: (agent: BackgroundAgent) => void;
  onTogglePause: (agent: BackgroundAgent) => void;
  onSaveAgent: (id: string, input: UpdateBackgroundAgentInput) => Promise<void>;
  onDeleteAgent: (
    agent: BackgroundAgent,
  ) => Promise<boolean | undefined> | Promise<void>;
  onRotateToken: (agent: BackgroundAgent) => void;
  onToggleBotGrant: (agentId: string, botId: string, granted: boolean) => void;
  onProbeDraft: (input: ProbeDraftInput) => Promise<DriverProbeResult>;
  onCreateAgent: (
    input: CreateBackgroundAgentInput,
  ) => Promise<CreatedAgentResult | undefined> | Promise<void>;
  onSessionAction: (sessionId: string, input: SessionActionInput) => void;
  onFetchUpstreamAcp?: (url: string) => void;
}

/**
 * Presentational `/background-agents` screen orchestrating all 3 tabs (`Agents` | `Active runs` |
 * `Registry`) plus the `+ Add Background Agent` and `Configure` inset sheets.
 */
export function BackgroundAgentsView({
  agents,
  detected,
  detectScope,
  sessions,
  manifests,
  bots,
  edition = "personal",
  initialTab = "agents",
  initialAddOpen = false,
  isLoading = false,
  loadError = null,
  onRetryLoad,
  onTabChange,
  onAddOpenChange,
  rotatedToken = null,
  onDismissRotatedToken,
  probeFeedback = {},
  rescanningLocal = false,
  enablingLocalIds,
  enablingAllLocal = false,
  busyGrantKey = null,
  busySessionId = null,
  submittingCreate = false,
  probingDraft = false,
  savingConfig = false,
  deletingConfig = false,
  rotatingToken = false,
  loadingUpstreamRegistry = false,
  onRescanLocal,
  onEnableLocalOne,
  onEnableLocalAllReady,
  onTestAgent,
  onTogglePause,
  onSaveAgent,
  onDeleteAgent,
  onRotateToken,
  onToggleBotGrant,
  onProbeDraft,
  onCreateAgent,
  onSessionAction,
  onFetchUpstreamAcp,
}: BackgroundAgentsViewProps) {
  const [subTab, setSubTab] = useState<BackgroundAgentsSubTab>(initialTab);
  const [searchQuery, setSearchQuery] = useState("");
  const [localityFilter, setLocalityFilter] = useState<LocalityFilter>("all");
  const [addSheetOpen, setAddSheetOpen] = useState(initialAddOpen);
  const [addSheetTab, setAddSheetTab] = useState<AddSheetTab>("local");
  const [preloadedManifestJson, setPreloadedManifestJson] = useState<
    string | null
  >(null);
  const [selectedTemplate, setSelectedTemplate] =
    useState<BackgroundAgentManifest | null>(null);
  const [configAgentId, setConfigAgentId] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setAddSheetOpen(initialAddOpen);
  }, [initialAddOpen]);

  const handleSubTabChange = (next: BackgroundAgentsSubTab) => {
    setSubTab(next);
    onTabChange?.(next);
  };

  const handleAddSheetOpenChange = (next: boolean) => {
    setAddSheetOpen(next);
    if (!next) setSelectedTemplate(null);
    onAddOpenChange?.(next);
  };

  const activeRunsCount = useMemo(
    () =>
      sessions.filter(
        (s) => isActiveBackgroundSession(s) || isNeedsDecisionSession(s),
      ).length,
    [sessions],
  );

  const configAgent = useMemo(
    () => agents.find((a) => a.id === configAgentId) ?? null,
    [agents, configAgentId],
  );

  const openAddSheet = (
    targetTab: AddSheetTab = "local",
    manifestJson: string | null = null,
    template: BackgroundAgentManifest | null = null,
  ) => {
    setAddSheetTab(targetTab);
    setPreloadedManifestJson(manifestJson);
    setSelectedTemplate(template);
    handleAddSheetOpenChange(true);
  };

  const handleSetupTemplate = (manifest: BackgroundAgentManifest) => {
    const isRemoteGateway =
      manifest.locality === "remote_http" ||
      manifest.driver === "hermes_gateway" ||
      manifest.driver === "openclaw_gateway" ||
      manifest.driver === "a2a_http";
    openAddSheet(
      isRemoteGateway ? "remote" : "local",
      JSON.stringify(manifest, null, 2),
      manifest,
    );
  };

  return (
    <PageShell
      action={
        <Button
          onClick={() => openAddSheet("local", null, null)}
          size="sm"
          type="button"
          variant="default"
        >
          <IconPlus className="size-3.5" stroke={2} />
          Add agent
        </Button>
      }
      className={CAPABILITIES_SHELL_CLASS}
      description="Connect local CLIs and remote gateways your Bots can delegate long-running tasks to."
      descriptionAsTooltip
      title="Agents"
      width="wide"
    >
      {/* Unified search + 3-tab SegmentedTabs toolbar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchField
          aria-label="Search agents"
          className="min-w-[210px] flex-1"
          onValueChange={setSearchQuery}
          placeholder="Search agents, transports, or workspaces…"
          value={searchQuery}
        />
        <SegmentedTabs
          aria-label="Agents sections"
          onValueChange={handleSubTabChange}
          options={[
            { value: "agents", label: "Agents", count: agents.length },
            { value: "runs", label: "Active runs", count: activeRunsCount },
            { value: "registry", label: "Registry" },
          ]}
          size="sm"
          value={subTab}
        />
      </div>

      {loadError ? (
        <div
          className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-destructive/30 bg-[color-mix(in_oklab,var(--destructive)_11%,var(--card))] px-3.5 py-2.5 text-[12px] text-destructive"
          role="alert"
        >
          <span className="inline-flex items-center gap-2">
            <IconAlertTriangle className="size-4 shrink-0" stroke={1.75} />
            <span>{loadError}</span>
          </span>
          {onRetryLoad ? (
            <Button
              onClick={onRetryLoad}
              size="sm"
              type="button"
              variant="secondary"
            >
              Retry
            </Button>
          ) : null}
        </div>
      ) : null}

      {rotatedToken && configAgent?.id !== rotatedToken.agentId ? (
        <SurfaceCard
          className="mt-4 flex flex-col gap-2 border-success/30 bg-[color-mix(in_oklab,var(--success)_10%,var(--card))] p-3.5"
          data-slot="rotated-token-banner"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-[12px] text-foreground">
              <IconKey className="size-3.5 text-foreground" stroke={1.75} />
              New one-time callback token for {rotatedToken.agentName}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                onClick={() => {
                  if (
                    typeof navigator !== "undefined" &&
                    navigator.clipboard?.writeText
                  ) {
                    void navigator.clipboard
                      .writeText(rotatedToken.token)
                      .then(() =>
                        toast.add({
                          title: "Copied callback token",
                          type: "info",
                        }),
                      )
                      .catch(() =>
                        toast.add({
                          title: "Copy the token manually from the box",
                          type: "info",
                        }),
                      );
                  }
                }}
                size="sm"
                type="button"
                variant="secondary"
              >
                <IconCopy className="size-3" stroke={1.75} />
                Copy token
              </Button>
              {onDismissRotatedToken ? (
                <Button
                  className="text-muted-foreground hover:text-foreground"
                  onClick={onDismissRotatedToken}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  Dismiss
                </Button>
              ) : null}
            </div>
          </div>
          <code className="block break-all rounded-md border border-hairline bg-background px-2.5 py-1.5 font-mono text-[11px] text-foreground select-all">
            {rotatedToken.token}
          </code>
        </SurfaceCard>
      ) : null}

      {isLoading && agents.length === 0 && sessions.length === 0 ? (
        <div className="mt-6 flex flex-col gap-3">
          <Loading label="Loading Agents">
            <ShimmerBar h={56} radius={10} />
            <ShimmerBar h={56} radius={10} />
            <ShimmerBar h={56} radius={10} />
          </Loading>
        </div>
      ) : null}

      {!isLoading && subTab === "agents" ? (
        <AgentsTab
          agents={agents}
          bots={bots}
          busyGrantKey={busyGrantKey}
          detected={detected}
          enablingAllLocal={enablingAllLocal}
          enablingLocalIds={enablingLocalIds}
          localityFilter={localityFilter}
          onConfigureAgent={(agent) => setConfigAgentId(agent.id)}
          onDeleteAgent={(agent) => void onDeleteAgent(agent)}
          onEnableLocalAllReady={onEnableLocalAllReady}
          onEnableLocalOne={onEnableLocalOne}
          onJumpToRuns={() => handleSubTabChange("runs")}
          onLocalityFilterChange={setLocalityFilter}
          onOpenAddSheet={() => openAddSheet("local", null, null)}
          onRescanLocal={onRescanLocal}
          onResetFilters={() => {
            setSearchQuery("");
            setLocalityFilter("all");
          }}
          onRotateToken={onRotateToken}
          onSetupTemplate={handleSetupTemplate}
          onTestAgent={onTestAgent}
          onToggleBotGrant={onToggleBotGrant}
          onTogglePause={onTogglePause}
          probeFeedback={probeFeedback}
          rescanningLocal={rescanningLocal}
          searchQuery={searchQuery}
        />
      ) : null}

      {!isLoading && subTab === "runs" ? (
        <MissionControlTab
          agents={agents}
          busySessionId={busySessionId}
          onSessionAction={onSessionAction}
          searchQuery={searchQuery}
          sessions={sessions}
        />
      ) : null}

      {!isLoading && subTab === "registry" ? (
        <RegistryTab
          loadingUpstream={loadingUpstreamRegistry}
          manifests={manifests}
          onFetchUpstreamAcp={onFetchUpstreamAcp}
          onImportManifest={(manifest) =>
            openAddSheet(
              "manifest",
              JSON.stringify(manifest, null, 2),
              manifest,
            )
          }
          searchQuery={searchQuery}
        />
      ) : null}

      <AddAgentSheet
        bots={bots}
        detectScope={detectScope}
        detected={detected}
        edition={edition}
        initialManifestJson={preloadedManifestJson}
        initialTab={addSheetTab}
        initialTemplate={selectedTemplate}
        onCreateAgent={onCreateAgent}
        onOpenChange={handleAddSheetOpenChange}
        onProbeDraft={onProbeDraft}
        onRescanLocal={onRescanLocal}
        open={addSheetOpen}
        probing={probingDraft}
        registryManifests={manifests}
        rescanning={rescanningLocal}
        submitting={submittingCreate}
      />

      <ConfigureAgentSheet
        agent={configAgent}
        bots={bots}
        busyGrantKey={busyGrantKey}
        deleting={deletingConfig}
        onDelete={async (agent) => {
          const deleted = await onDeleteAgent(agent);
          if (deleted !== false) {
            setConfigAgentId(null);
          }
        }}
        onDismissRotatedToken={onDismissRotatedToken}
        onOpenChange={(next) => {
          if (!next) setConfigAgentId(null);
        }}
        onRotateToken={onRotateToken}
        onSave={onSaveAgent}
        onToggleBotGrant={onToggleBotGrant}
        open={configAgent !== null}
        rotatedToken={
          rotatedToken && configAgent && rotatedToken.agentId === configAgent.id
            ? rotatedToken.token
            : null
        }
        rotatingToken={rotatingToken}
        saving={savingConfig}
      />
    </PageShell>
  );
}

/**
 * Live `/background-agents` route container wired to TanStack Query hooks and live SSE updates.
 */
export function BackgroundAgentsPage({
  initialTab = "agents",
  initialAddOpen = false,
  onTabChange,
  onAddOpenChange,
}: {
  initialTab?: BackgroundAgentsSubTab;
  initialAddOpen?: boolean;
  onTabChange?: (tab: BackgroundAgentsSubTab) => void;
  onAddOpenChange?: (open: boolean) => void;
}) {
  useBackgroundAgentStream(true);

  const agentsQuery = useQuery(
    backgroundAgentsQueryOptions({
      includeCatalog: true,
      includeDetected: true,
    }),
  );
  const detectedQuery = useQuery(detectedLocalBackgroundAgentsQueryOptions());
  const sessionsQuery = useQuery(backgroundAgentSessionsQueryOptions());
  const registryQuery = useQuery(backgroundAgentRegistryQueryOptions());
  const botsQuery = useQuery(agentListQueryOptions(false));
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;

  const createMutation = useCreateBackgroundAgent();
  const updateMutation = useUpdateBackgroundAgent();
  const deleteMutation = useDeleteBackgroundAgent();
  const probeMutation = useProbeBackgroundAgent();
  const probeDraftMutation = useProbeDraftBackgroundAgent();
  const grantMutation = useToggleBotBackgroundAgentGrant();
  const rotateTokenMutation = useRotateBackgroundAgentToken();
  const detectMutation = useDetectLocalBackgroundAgents();
  const importRegistryMutation = useImportBackgroundAgentRegistry();
  const sessionActionMutation = useBackgroundAgentSessionAction();
  const { confirm, dialog: confirmDialog } = useConfirm();

  const [probeFeedback, setProbeFeedback] = useState<
    Record<string, AgentProbeFeedback | undefined>
  >({});
  const [enablingLocalIds, setEnablingLocalIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [enablingAllLocal, setEnablingAllLocal] = useState(false);
  const [upstreamManifests, setUpstreamManifests] = useState<
    BackgroundAgentManifest[]
  >([]);
  const [rotatedToken, setRotatedToken] = useState<RotatedTokenBanner | null>(
    null,
  );

  const edition = capabilities?.edition === "team" ? "team" : "personal";
  const rawAgents = agentsQuery.data?.agents ?? [];
  const grantQueries = useQueries({
    queries: rawAgents.map((agent) => ({
      ...backgroundAgentGrantsQueryOptions(agent.id),
      enabled: agent.grantedBotIds === undefined,
    })),
  });
  const detected =
    detectedQuery.data?.detected ?? agentsQuery.data?.detected ?? [];
  const sessions = sessionsQuery.data?.sessions ?? [];
  const manifests = useMemo(() => {
    const base =
      registryQuery.data?.manifests ?? agentsQuery.data?.catalog ?? [];
    if (upstreamManifests.length === 0) return base;
    const seen = new Set(base.map((m) => m.id));
    return [...base, ...upstreamManifests.filter((m) => !seen.has(m.id))];
  }, [
    registryQuery.data?.manifests,
    agentsQuery.data?.catalog,
    upstreamManifests,
  ]);

  const bots: GrantableBot[] = useMemo(
    () =>
      (botsQuery.data ?? []).map((b) => ({
        id: b.id,
        name: b.name,
        avatarSeed: b.avatarSeed,
        avatarDesign: b.avatarDesign ?? null,
      })),
    [botsQuery.data],
  );

  const grantsByAgentId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (let idx = 0; idx < rawAgents.length; idx += 1) {
      const agent = rawAgents[idx];
      const grantData = grantQueries[idx]?.data;
      if (agent && Array.isArray(grantData)) {
        map.set(
          agent.id,
          grantData.map((g) => g.botId),
        );
      }
    }
    return map;
  }, [rawAgents, grantQueries]);

  const agents = useMemo(
    () => enrichBackgroundAgents(rawAgents, grantsByAgentId, sessions, bots),
    [rawAgents, grantsByAgentId, sessions, bots],
  );

  const handleEnableBinary = async (binary: DetectedLocalAgent) => {
    setEnablingLocalIds((prev) => new Set(prev).add(binary.id));
    try {
      await createMutation.mutateAsync({
        name: binary.name,
        slug: slugifyAgentName(binary.manifestId || binary.name),
        manifestId: binary.manifestId,
        description: binary.authHint,
        driver: binary.driver,
        executionLocality: "local_host",
        authMode: "consumer_oauth",
        visibility: "private",
        commandConfig: {
          command: binary.command,
          args: binary.args,
          worktreeEnabled: binary.worktreeSupported ?? true,
        },
        grantBotIds: edition === "personal" ? bots.map((b) => b.id) : [],
        issueCallbackToken: true,
      });
      toast.add({ title: `Enabled ${binary.name}`, type: "success" });
    } catch (err) {
      toast.add({
        title:
          err instanceof Error ? err.message : `Couldn't enable ${binary.name}`,
        type: "error",
      });
    } finally {
      setEnablingLocalIds((prev) => {
        const next = new Set(prev);
        next.delete(binary.id);
        return next;
      });
    }
  };

  const handleEnableAllReady = async (binaries: DetectedLocalAgent[]) => {
    setEnablingAllLocal(true);
    let succeeded = 0;
    for (const bin of binaries) {
      try {
        await createMutation.mutateAsync({
          name: bin.name,
          slug: slugifyAgentName(bin.manifestId || bin.name),
          manifestId: bin.manifestId,
          description: bin.authHint,
          driver: bin.driver,
          executionLocality: "local_host",
          authMode: "consumer_oauth",
          visibility: "private",
          commandConfig: {
            command: bin.command,
            args: bin.args,
            worktreeEnabled: bin.worktreeSupported ?? true,
          },
          grantBotIds: edition === "personal" ? bots.map((b) => b.id) : [],
          issueCallbackToken: true,
        });
        succeeded += 1;
      } catch {
        // Continue enabling remaining binaries cleanly.
      }
    }
    setEnablingAllLocal(false);
    if (succeeded > 0) {
      toast.add({
        title: `Enabled ${succeeded} local ${succeeded === 1 ? "agent" : "agents"}`,
        type: "success",
      });
    }
  };

  const handleTestAgent = async (agent: BackgroundAgent) => {
    setProbeFeedback((prev) => ({
      ...prev,
      [agent.id]: { tone: "testing", text: `Probing ${agent.name}…` },
    }));
    try {
      const result = await probeMutation.mutateAsync(agent.id);
      if (result.ok) {
        setProbeFeedback((prev) => ({
          ...prev,
          [agent.id]: {
            tone: "ok",
            text:
              result.message ??
              `Connected${result.latencyMs ? ` · ${result.latencyMs}ms` : ""}${result.version ? ` · ${result.version}` : ""}`,
          },
        }));
      } else if (
        result.status === "needs_auth" ||
        result.status === "pending_pairing"
      ) {
        setProbeFeedback((prev) => ({
          ...prev,
          [agent.id]: {
            tone: "warn",
            text:
              result.authInstructions ??
              result.error ??
              `Agent status: ${result.status}`,
          },
        }));
      } else {
        setProbeFeedback((prev) => ({
          ...prev,
          [agent.id]: {
            tone: "err",
            text: result.error ?? `Probe returned status: ${result.status}`,
          },
        }));
      }
    } catch (err) {
      setProbeFeedback((prev) => ({
        ...prev,
        [agent.id]: {
          tone: "err",
          text: err instanceof Error ? err.message : "Probe failed.",
        },
      }));
    }
  };

  const handleTogglePause = (agent: BackgroundAgent) => {
    const nextEnabled = !agent.enabled || agent.status === "paused";
    updateMutation.mutate(
      {
        id: agent.id,
        input: {
          enabled: nextEnabled,
          status: nextEnabled ? "online" : "paused",
        },
      },
      {
        onSuccess: () =>
          toast.add({
            title: nextEnabled
              ? `Resumed ${agent.name}`
              : `Paused ${agent.name}`,
            type: "info",
          }),
        onError: (err) =>
          toast.add({
            title:
              err instanceof Error
                ? err.message
                : `Couldn't update ${agent.name}`,
            type: "error",
          }),
      },
    );
  };

  const handleDeleteAgent = async (
    agent: BackgroundAgent,
  ): Promise<boolean> => {
    const ok = await confirm({
      title: `Disconnect ${agent.name}?`,
      description:
        "Active runs will be cancelled and stored credentials revoked immediately.",
      confirmLabel: "Disconnect",
      tone: "destructive",
    });
    if (!ok) return false;
    try {
      await deleteMutation.mutateAsync(agent.id);
      toast.add({ title: `Disconnected ${agent.name}`, type: "info" });
      return true;
    } catch (err) {
      toast.add({
        title:
          err instanceof Error
            ? err.message
            : `Couldn't disconnect ${agent.name}`,
        type: "error",
      });
      return false;
    }
  };

  const handleRotateToken = (agent: BackgroundAgent) => {
    rotateTokenMutation.mutate(
      { id: agent.id, action: "rotate", target: "callback_token" },
      {
        onSuccess: (res) => {
          const secret = res.token ?? res.callbackToken ?? res.webhookSecret;
          if (secret) {
            setRotatedToken({
              agentId: agent.id,
              agentName: agent.name,
              token: secret,
            });
            if (
              typeof navigator !== "undefined" &&
              navigator.clipboard?.writeText
            ) {
              void navigator.clipboard
                .writeText(secret)
                .then(() => {
                  toast.add({
                    title: `Rotated callback token for ${agent.name} · copied to clipboard`,
                    type: "success",
                  });
                })
                .catch(() => {
                  toast.add({
                    title: `Rotated callback token for ${agent.name} · copy the one-time token shown`,
                    type: "success",
                  });
                });
              return;
            }
          }
          toast.add({
            title: secret
              ? `Rotated callback token for ${agent.name} · copy the one-time token shown`
              : `Rotated callback token for ${agent.name}`,
            type: "success",
          });
        },
        onError: (err) =>
          toast.add({
            title:
              err instanceof Error
                ? err.message
                : "Couldn't rotate callback token.",
            type: "error",
          }),
      },
    );
  };

  const handleToggleBotGrant = (
    agentId: string,
    botId: string,
    granted: boolean,
  ) => {
    grantMutation.mutate(
      { backgroundAgentId: agentId, botId, granted },
      {
        onError: (err) =>
          toast.add({
            title:
              err instanceof Error ? err.message : "Couldn't update Bot grant.",
            type: "error",
          }),
      },
    );
  };

  const handleFetchUpstreamAcp = (url: string) => {
    importRegistryMutation.mutate(
      { url },
      {
        onSuccess: (res) => {
          if (res.manifests && res.manifests.length > 0) {
            setUpstreamManifests(res.manifests);
            toast.add({
              title: `Synced ${res.manifests.length} ACP Registry entries`,
              type: "success",
            });
          }
        },
        onError: (err) =>
          toast.add({
            title:
              err instanceof Error
                ? err.message
                : "Couldn't sync upstream ACP Registry.",
            type: "error",
          }),
      },
    );
  };

  const busyGrantKey =
    grantMutation.isPending && grantMutation.variables
      ? `${grantMutation.variables.backgroundAgentId}:${grantMutation.variables.botId}`
      : null;

  const loadError =
    agentsQuery.error instanceof Error
      ? agentsQuery.error.message
      : sessionsQuery.error instanceof Error
        ? sessionsQuery.error.message
        : null;

  return (
    <>
      <BackgroundAgentsView
        agents={agents}
        bots={bots}
        busyGrantKey={busyGrantKey}
        busySessionId={
          sessionActionMutation.isPending
            ? (sessionActionMutation.variables?.sessionId ?? null)
            : null
        }
        deletingConfig={deleteMutation.isPending}
        detectScope={detectedQuery.data?.scope}
        detected={detected}
        edition={edition}
        enablingAllLocal={enablingAllLocal}
        enablingLocalIds={enablingLocalIds}
        initialAddOpen={initialAddOpen}
        initialTab={initialTab}
        isLoading={agentsQuery.isPending && !agentsQuery.data}
        loadError={loadError}
        loadingUpstreamRegistry={importRegistryMutation.isPending}
        manifests={manifests}
        onAddOpenChange={onAddOpenChange}
        onCreateAgent={async (input) => {
          const res = await createMutation.mutateAsync(input);
          toast.add({ title: `Connected ${input.name}`, type: "success" });
          return res;
        }}
        onDeleteAgent={handleDeleteAgent}
        onDismissRotatedToken={() => setRotatedToken(null)}
        onEnableLocalAllReady={(bins) => void handleEnableAllReady(bins)}
        onEnableLocalOne={(bin) => void handleEnableBinary(bin)}
        onFetchUpstreamAcp={handleFetchUpstreamAcp}
        onProbeDraft={(input) => probeDraftMutation.mutateAsync(input)}
        onRescanLocal={() =>
          detectMutation.mutate(undefined, {
            onSuccess: (res) =>
              toast.add({
                title: `Scan complete · ${res.detected.length} local CLIs found`,
                type: "info",
              }),
          })
        }
        onRetryLoad={() => {
          void agentsQuery.refetch();
          void sessionsQuery.refetch();
        }}
        onRotateToken={handleRotateToken}
        onSaveAgent={async (id, input) => {
          await updateMutation.mutateAsync({ id, input });
          toast.add({
            title: "Saved agent changes",
            type: "success",
          });
        }}
        onSessionAction={(sessionId, input) =>
          sessionActionMutation.mutate(
            { sessionId, input },
            {
              onSuccess: () =>
                toast.add({
                  title:
                    input.action === "steer"
                      ? "Mid-run steer sent"
                      : input.action === "cancel"
                        ? "Background run cancelled"
                        : "Decision sent to worker",
                  type: "success",
                }),
              onError: (err) =>
                toast.add({
                  title:
                    err instanceof Error
                      ? err.message
                      : "Couldn't apply action.",
                  type: "error",
                }),
            },
          )
        }
        onTabChange={onTabChange}
        onTestAgent={(agent) => void handleTestAgent(agent)}
        onToggleBotGrant={handleToggleBotGrant}
        onTogglePause={handleTogglePause}
        probeFeedback={probeFeedback}
        probingDraft={probeDraftMutation.isPending}
        rescanningLocal={detectMutation.isPending}
        rotatedToken={rotatedToken}
        rotatingToken={rotateTokenMutation.isPending}
        savingConfig={updateMutation.isPending}
        sessions={sessions}
        submittingCreate={createMutation.isPending}
      />
      {confirmDialog}
    </>
  );
}
