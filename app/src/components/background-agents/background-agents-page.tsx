import { IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { PageShell } from "@/components/layout/page-shell";
import {
  PrimaryButton,
  SearchField,
  SegmentedTabs,
  useConfirm,
} from "@/components/liquid";
import { toast } from "@/components/ui/toast";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type BackgroundAgent,
  type BackgroundAgentManifest,
  type BackgroundAgentSession,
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
import { AddAgentSheet, type AddSheetTab } from "./add-agent-sheet";
import {
  type AgentProbeFeedback,
  AgentsTab,
  type LocalityFilter,
} from "./agents-tab";
import type { GrantableBot } from "./bot-grants-popover";
import { ConfigureAgentSheet } from "./configure-agent-sheet";
import { MissionControlTab } from "./mission-control-tab";
import { RegistryTab } from "./registry-tab";

export type BackgroundAgentsSubTab = "agents" | "runs" | "registry";

export interface BackgroundAgentsViewProps {
  agents: readonly BackgroundAgent[];
  detected: readonly DetectedLocalAgent[];
  sessions: readonly BackgroundAgentSession[];
  manifests: readonly BackgroundAgentManifest[];
  bots: readonly GrantableBot[];
  edition?: "personal" | "team";
  initialTab?: BackgroundAgentsSubTab;
  initialAddOpen?: boolean;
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
  onDeleteAgent: (agent: BackgroundAgent) => Promise<void>;
  onRotateToken: (agent: BackgroundAgent) => void;
  onToggleBotGrant: (agentId: string, botId: string, granted: boolean) => void;
  onProbeDraft: (input: ProbeDraftInput) => Promise<DriverProbeResult>;
  onCreateAgent: (input: CreateBackgroundAgentInput) => Promise<void>;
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
  sessions,
  manifests,
  bots,
  edition = "personal",
  initialTab = "agents",
  initialAddOpen = false,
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
  const [configAgentId, setConfigAgentId] = useState<string | null>(null);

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
  ) => {
    setAddSheetTab(targetTab);
    setPreloadedManifestJson(manifestJson);
    setAddSheetOpen(true);
  };

  return (
    <PageShell
      action={
        <PrimaryButton
          icon={<IconPlus className="size-3.5" stroke={2.1} />}
          onClick={() => openAddSheet("local", null)}
          size="sm"
        >
          Add background agent
        </PrimaryButton>
      }
      description="Connect local CLI coding agents and remote gateway workers your Bots can delegate long-running tasks to and receive async callbacks from."
      title="Background Agents"
      width="wide"
    >
      {/* Unified search + 3-tab Liquid SegmentedTabs toolbar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchField
          aria-label="Search background agents"
          className="min-w-[210px] flex-1"
          onValueChange={setSearchQuery}
          placeholder="Search background agents, transports, or workspaces…"
          value={searchQuery}
        />
        <SegmentedTabs
          aria-label="Background Agents sections"
          onValueChange={setSubTab}
          options={[
            { value: "agents", label: "Agents", count: agents.length },
            { value: "runs", label: "Active runs", count: activeRunsCount },
            { value: "registry", label: "Registry" },
          ]}
          size="sm"
          value={subTab}
        />
      </div>

      {subTab === "agents" ? (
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
          onJumpToRuns={() => setSubTab("runs")}
          onLocalityFilterChange={setLocalityFilter}
          onOpenAddSheet={() => openAddSheet("local", null)}
          onRescanLocal={onRescanLocal}
          onResetFilters={() => {
            setSearchQuery("");
            setLocalityFilter("all");
          }}
          onRotateToken={onRotateToken}
          onTestAgent={onTestAgent}
          onToggleBotGrant={onToggleBotGrant}
          onTogglePause={onTogglePause}
          probeFeedback={probeFeedback}
          rescanningLocal={rescanningLocal}
          searchQuery={searchQuery}
        />
      ) : null}

      {subTab === "runs" ? (
        <MissionControlTab
          agents={agents}
          busySessionId={busySessionId}
          onSessionAction={onSessionAction}
          searchQuery={searchQuery}
          sessions={sessions}
        />
      ) : null}

      {subTab === "registry" ? (
        <RegistryTab
          loadingUpstream={loadingUpstreamRegistry}
          manifests={manifests}
          onFetchUpstreamAcp={onFetchUpstreamAcp}
          onImportManifest={(manifest) =>
            openAddSheet("manifest", JSON.stringify(manifest, null, 2))
          }
          searchQuery={searchQuery}
        />
      ) : null}

      <AddAgentSheet
        bots={bots}
        detected={detected}
        edition={edition}
        initialManifestJson={preloadedManifestJson}
        initialTab={addSheetTab}
        onCreateAgent={onCreateAgent}
        onOpenChange={setAddSheetOpen}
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
          await onDeleteAgent(agent);
          setConfigAgentId(null);
        }}
        onOpenChange={(next) => {
          if (!next) setConfigAgentId(null);
        }}
        onRotateToken={onRotateToken}
        onSave={onSaveAgent}
        onToggleBotGrant={onToggleBotGrant}
        open={configAgent !== null}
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
}: {
  initialTab?: BackgroundAgentsSubTab;
  initialAddOpen?: boolean;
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

  const edition = capabilities?.edition === "team" ? "team" : "personal";
  const agents = agentsQuery.data?.agents ?? [];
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

  const handleDeleteAgent = async (agent: BackgroundAgent) => {
    const ok = await confirm({
      title: `Disconnect ${agent.name}?`,
      description:
        "Active background runs will be cancelled and all Vault credentials for this worker will be revoked immediately.",
      confirmLabel: "Disconnect",
      tone: "destructive",
    });
    if (!ok) return;
    try {
      await deleteMutation.mutateAsync(agent.id);
      toast.add({ title: `Disconnected ${agent.name}`, type: "info" });
    } catch (err) {
      toast.add({
        title:
          err instanceof Error
            ? err.message
            : `Couldn't disconnect ${agent.name}`,
        type: "error",
      });
    }
  };

  const handleRotateToken = (agent: BackgroundAgent) => {
    rotateTokenMutation.mutate(
      { id: agent.id, action: "rotate", target: "callback_token" },
      {
        onSuccess: (res) => {
          if (
            res.token &&
            typeof navigator !== "undefined" &&
            navigator.clipboard?.writeText
          ) {
            void navigator.clipboard.writeText(res.token).catch(() => {});
          }
          toast.add({
            title: `Rotated callback token for ${agent.name}`,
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
        detected={detected}
        edition={edition}
        enablingAllLocal={enablingAllLocal}
        enablingLocalIds={enablingLocalIds}
        initialAddOpen={initialAddOpen}
        initialTab={initialTab}
        loadingUpstreamRegistry={importRegistryMutation.isPending}
        manifests={manifests}
        onCreateAgent={async (input) => {
          await createMutation.mutateAsync(input);
          toast.add({ title: `Connected ${input.name}`, type: "success" });
        }}
        onDeleteAgent={handleDeleteAgent}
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
        onRotateToken={handleRotateToken}
        onSaveAgent={async (id, input) => {
          await updateMutation.mutateAsync({ id, input });
          toast.add({
            title: "Saved Background Agent changes",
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
        onTestAgent={(agent) => void handleTestAgent(agent)}
        onToggleBotGrant={handleToggleBotGrant}
        onTogglePause={handleTogglePause}
        probeFeedback={probeFeedback}
        probingDraft={probeDraftMutation.isPending}
        rescanningLocal={detectMutation.isPending}
        rotatingToken={rotateTokenMutation.isPending}
        savingConfig={updateMutation.isPending}
        sessions={sessions}
        submittingCreate={createMutation.isPending}
      />
      {confirmDialog}
    </>
  );
}
