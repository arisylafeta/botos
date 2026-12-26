import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconRefresh,
} from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { SegmentedTabs } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  type BackgroundAgent,
  type BackgroundAgentCommandConfig,
  type BackgroundAgentDriverId,
  type BackgroundAgentManifest,
  type BackgroundAgentRemoteConfig,
  type CreateBackgroundAgentInput,
  checkClientEndpointUrl,
  type DetectedLocalAgent,
  type DriverCapabilities,
  type DriverProbeResult,
  mcpCallbackUrl,
  type ProbeDraftInput,
  slugifyAgentName,
  validateBackgroundAgentManifest,
  validateHermesProfile,
} from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import { AddLocalCliPanel } from "./add-local-cli-panel";
import {
  AddManifestPanel,
  DEFAULT_STARTER_MANIFEST_JSON,
} from "./add-manifest-panel";
import {
  AddRemoteGatewayPanel,
  type RemotePreset,
} from "./add-remote-gateway-panel";
import { copyToClipboard } from "./bg-parts";
import type { GrantableBot } from "./bot-grants-popover";

export type AddSheetTab = "local" | "remote" | "manifest";

export interface CreatedAgentResult {
  agent: BackgroundAgent;
  callbackToken?: string | null;
}

export interface AddAgentSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: AddSheetTab;
  initialManifestJson?: string | null;
  initialTemplate?: BackgroundAgentManifest | null;
  edition?: "personal" | "team";
  detected: readonly DetectedLocalAgent[];
  detectScope?: "local_host" | "desktop_only";
  bots: readonly GrantableBot[];
  registryManifests: readonly BackgroundAgentManifest[];
  submitting?: boolean;
  probing?: boolean;
  rescanning?: boolean;
  onRescanLocal: () => void;
  onProbeDraft: (input: ProbeDraftInput) => Promise<DriverProbeResult>;
  onCreateAgent: (
    input: CreateBackgroundAgentInput,
  ) => Promise<CreatedAgentResult | undefined> | Promise<void>;
}

function buildPostCreateSnippet(
  agent: BackgroundAgent,
  callbackToken: string,
  mcpUrl: string,
  template: BackgroundAgentManifest | null,
): { title: string; content: string } {
  const snippetTemplate = template?.remote?.callbackSnippetTemplate;
  if (snippetTemplate) {
    return {
      title: snippetTemplate.title,
      content: snippetTemplate.template
        .replaceAll("{{MCP_CONNECTION_URL}}", mcpUrl)
        .replaceAll("{{CALLBACK_TOKEN}}", callbackToken),
    };
  }
  if (agent.driver === "hermes_gateway") {
    return {
      title: "Hermes config.yaml (MCP Callback Server)",
      content: `mcp_servers:\n  supabots:\n    url: "${mcpUrl}"\n    headers:\n      Authorization: "Bearer ${callbackToken}"\n    timeout: 120`,
    };
  }
  if (agent.driver === "openclaw_gateway") {
    return {
      title: "OpenClaw Streamable HTTP MCP Setup",
      content: `openclaw mcp set supabots '{\n  "url": "${mcpUrl}",\n  "transport": "streamable-http",\n  "headers": { "Authorization": "Bearer ${callbackToken}" }\n}'`,
    };
  }
  return {
    title: "Supabots MCP Callback Config",
    content: JSON.stringify(
      {
        mcpServers: {
          supabots: {
            url: mcpUrl,
            headers: { Authorization: `Bearer ${callbackToken}` },
          },
        },
      },
      null,
      2,
    ),
  };
}

/**
 * Guided `+ Add Background Agent` Inset Sheet (`SheetContent variant="inset"`).
 * Composes Local CLI, Remote / Cloud, and Custom Manifest panels plus a post-create
 * confirmation state surfacing the minted callback token and real MCP callback URL.
 */
export function AddAgentSheet({
  open,
  onOpenChange,
  initialTab = "local",
  initialManifestJson = null,
  initialTemplate = null,
  edition = "personal",
  detected,
  detectScope,
  bots,
  registryManifests,
  submitting = false,
  probing = false,
  rescanning = false,
  onRescanLocal,
  onProbeDraft,
  onCreateAgent,
}: AddAgentSheetProps) {
  const [tab, setTab] = useState<AddSheetTab>(initialTab);
  const [createdResult, setCreatedResult] = useState<CreatedAgentResult | null>(
    null,
  );

  // Local CLI state (empty workspace + neutral placeholder)
  const [selectedLocalId, setSelectedLocalId] = useState<string>(() => {
    if (initialTemplate) {
      return (
        detected.find((d) => d.manifestId === initialTemplate.id)?.id ?? ""
      );
    }
    return detected[0]?.id ?? "";
  });
  const [workspace, setWorkspace] = useState<string>("");
  const [worktreeEnabled, setWorktreeEnabled] = useState<boolean>(true);
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>(() =>
    edition === "personal" ? bots.map((b) => b.id) : [],
  );

  // Remote / Cloud state (empty inputs + neutral RFC 2606 placeholders)
  const [remotePreset, setRemotePreset] = useState<RemotePreset>("hermes");
  const [hermesUrl, setHermesUrl] = useState("");
  const [hermesProfile, setHermesProfile] = useState("");
  const [hermesKey, setHermesKey] = useState("");
  const [openclawMode, setOpenclawMode] = useState<"ws" | "http">("ws");
  const [openclawUrl, setOpenclawUrl] = useState("");
  const [openclawAgentId, setOpenclawAgentId] = useState("main");
  const [openclawToken, setOpenclawToken] = useState("");
  const [a2aUrl, setA2aUrl] = useState("");
  const [a2aToken, setA2aToken] = useState("");
  const [a2aDiscovered, setA2aDiscovered] = useState(false);
  const [remoteTestResult, setRemoteTestResult] = useState<{
    tone: "success" | "warning" | "error";
    text: string;
  } | null>(null);

  // Custom Manifest state
  const [manifestMode, setManifestMode] = useState<"editor" | "browse">(
    "editor",
  );
  const [manifestText, setManifestText] = useState<string>(
    initialManifestJson ?? DEFAULT_STARTER_MANIFEST_JSON,
  );
  const [submitError, setSubmitError] = useState<string | null>(null);

  const prevOpenRef = useRef(false);
  const detectedRef = useRef(detected);
  detectedRef.current = detected;

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (wasOpen && !open) {
      setHermesKey("");
      setOpenclawToken("");
      setA2aToken("");
      setCreatedResult(null);
      return;
    }

    if (!wasOpen && open) {
      setTab(initialTab);
      setSubmitError(null);
      setRemoteTestResult(null);
      setCreatedResult(null);
      if (initialManifestJson) {
        setManifestText(initialManifestJson);
        setManifestMode("editor");
      }
      if (initialTemplate) {
        if (initialTemplate.driver === "hermes_gateway") {
          setRemotePreset("hermes");
        } else if (initialTemplate.driver === "openclaw_gateway") {
          setRemotePreset("openclaw");
        } else if (initialTemplate.driver === "a2a_http") {
          setRemotePreset("a2a");
        }
        const match = detectedRef.current.find(
          (d) => d.manifestId === initialTemplate.id,
        );
        setSelectedLocalId(match ? match.id : "");
        if (initialTemplate.local?.worktree?.defaultEnabled !== undefined) {
          setWorktreeEnabled(initialTemplate.local.worktree.defaultEnabled);
        }
      } else {
        setSelectedLocalId(detectedRef.current[0]?.id ?? "");
      }
    }
  }, [open, initialTab, initialManifestJson, initialTemplate]);

  useEffect(() => {
    if (!open) return;
    if (edition === "personal" && bots.length > 0) {
      setSelectedBotIds((prev) =>
        prev.length === 0 ? bots.map((b) => b.id) : prev,
      );
    }
  }, [open, edition, bots]);

  useEffect(() => {
    if (initialTemplate) {
      const match = detected.find((d) => d.manifestId === initialTemplate.id);
      if (match && !selectedLocalId) {
        setSelectedLocalId(match.id);
      }
      return;
    }
    if (
      detected.length > 0 &&
      !detected.some((d) => d.id === selectedLocalId)
    ) {
      setSelectedLocalId(detected[0]?.id ?? "");
    }
  }, [detected, selectedLocalId, initialTemplate]);

  const pickedBinary = selectedLocalId
    ? (detected.find((b) => b.id === selectedLocalId) ?? null)
    : initialTemplate
      ? null
      : (detected[0] ?? null);
  const manifestValidation = useMemo(
    () => validateBackgroundAgentManifest(manifestText),
    [manifestText],
  );
  const hermesProfileError = useMemo(
    () => validateHermesProfile(hermesProfile),
    [hermesProfile],
  );

  const toggleBot = (botId: string) => {
    setSelectedBotIds((prev) =>
      prev.includes(botId)
        ? prev.filter((id) => id !== botId)
        : [...prev, botId],
    );
  };

  const buildRemoteDraft = (
    allowA2aPlaceholder = false,
  ): ProbeDraftInput & { name: string; description: string } => {
    if (remotePreset === "hermes") {
      const profile = hermesProfile.trim();
      return {
        name: profile ? `Hermes (${profile})` : "Hermes Gateway",
        description: `Remote Hermes gateway${profile ? ` · /p/${profile}` : ""}`,
        driver: "hermes_gateway",
        executionLocality: "remote_http",
        endpointUrl: hermesUrl.trim(),
        authMode: "service_token",
        outboundSecret: hermesKey.trim() || undefined,
        remoteConfig: { ...(profile ? { profile } : {}), transportMode: "sse" },
      };
    }
    if (remotePreset === "openclaw") {
      const isWs = openclawMode === "ws";
      return {
        name: "OpenClaw Gateway",
        description: isWs
          ? "WS :18789 V3 Ed25519 paired gateway"
          : "HTTP /v1/responses SSE gateway",
        driver: "openclaw_gateway",
        executionLocality: "remote_http",
        endpointUrl: openclawUrl.trim(),
        authMode: "service_token",
        outboundSecret: openclawToken.trim() || undefined,
        remoteConfig: {
          agentId: openclawAgentId.trim() || "main",
          transportMode: isWs ? "ws" : "http_responses",
        },
      };
    }
    return {
      name: "A2A Agent",
      description: "Remote A2A v1.0 / v0.3 compatible server",
      driver: "a2a_http",
      executionLocality: "remote_http",
      endpointUrl:
        a2aUrl.trim() ||
        (allowA2aPlaceholder ? "https://agent.example.com" : ""),
      authMode: a2aToken.trim() ? "service_token" : "none",
      outboundSecret: a2aToken.trim() || undefined,
      remoteConfig: { transportMode: "a2a" },
    };
  };

  const handleTestRemote = async (allowA2aPlaceholder = false) => {
    setSubmitError(null);
    if (remotePreset === "a2a") setA2aDiscovered(false);
    const draft = buildRemoteDraft(allowA2aPlaceholder);
    const urlCheck = checkClientEndpointUrl(draft.endpointUrl ?? "", {
      allowWs: remotePreset === "openclaw" && openclawMode === "ws",
    });
    if (!urlCheck.ok) {
      setRemoteTestResult({ tone: "error", text: urlCheck.error });
      return;
    }
    if (remotePreset === "hermes" && hermesProfileError) {
      setRemoteTestResult({ tone: "error", text: hermesProfileError });
      return;
    }
    try {
      const result = await onProbeDraft(draft);
      if (result.ok) {
        if (remotePreset === "a2a") setA2aDiscovered(true);
        setRemoteTestResult({
          tone: "success",
          text:
            result.message ??
            `Connected${result.latencyMs ? ` · ${result.latencyMs}ms` : ""}${result.version ? ` · ${result.version}` : ""}`,
        });
      } else if (result.status === "pending_pairing") {
        setRemoteTestResult({
          tone: "warning",
          text:
            result.authInstructions ??
            `Pending device pairing (${result.pairingRequestId ?? "approve on host"}).`,
        });
      } else {
        setRemoteTestResult({
          tone: "error",
          text: result.error ?? `Probe returned status: ${result.status}`,
        });
      }
    } catch (err) {
      setRemoteTestResult({
        tone: "error",
        text: err instanceof Error ? err.message : "Connection test failed.",
      });
    }
  };

  const finishCreate = (res: CreatedAgentResult | undefined) => {
    if (res?.agent && res.callbackToken) {
      setCreatedResult(res);
      return;
    }
    onOpenChange(false);
  };

  const handlePrimarySubmit = async () => {
    setSubmitError(null);

    if (tab === "local") {
      const sourceBinary = pickedBinary;
      const sourceTemplate =
        !sourceBinary && initialTemplate?.local ? initialTemplate : null;
      if (!sourceBinary && !sourceTemplate) {
        setSubmitError(
          "No local CLI binary selected. Re-scan or use Custom Manifest.",
        );
        return;
      }
      try {
        const input: CreateBackgroundAgentInput = sourceBinary
          ? {
              name: sourceBinary.name,
              slug: slugifyAgentName(
                sourceBinary.manifestId || sourceBinary.name,
              ),
              manifestId: sourceBinary.manifestId,
              description: sourceBinary.authHint,
              driver: sourceBinary.driver,
              executionLocality: "local_host",
              authMode: "consumer_oauth",
              visibility: "private",
              commandConfig: {
                command: sourceBinary.command,
                args: sourceBinary.args,
                allowedWorkspaces: workspace.trim() ? [workspace.trim()] : [],
                defaultWorkspace: workspace.trim() || undefined,
                worktreeEnabled,
              },
              grantBotIds: selectedBotIds,
              issueCallbackToken: true,
            }
          : {
              name: sourceTemplate?.name ?? "Local CLI",
              slug: slugifyAgentName(sourceTemplate?.id ?? "local-cli"),
              manifestId: sourceTemplate?.id ?? null,
              description: sourceTemplate?.description ?? "",
              driver: sourceTemplate?.driver ?? "acp_stdio",
              executionLocality: "local_host",
              authMode: sourceTemplate?.supportedAuthModes[0] ?? "none",
              visibility: "private",
              commandConfig: {
                command: sourceTemplate?.local?.spawn.command,
                args: sourceTemplate?.local?.spawn.args,
                envAllowlist: sourceTemplate?.local?.spawn.envAllowlist,
                allowedWorkspaces: workspace.trim() ? [workspace.trim()] : [],
                defaultWorkspace: workspace.trim() || undefined,
                worktreeEnabled,
              },
              capabilities: sourceTemplate?.capabilities,
              grantBotIds: selectedBotIds,
              issueCallbackToken: true,
            };
        finishCreate((await onCreateAgent(input)) ?? undefined);
      } catch (err) {
        setSubmitError(
          err instanceof Error ? err.message : "Could not connect local CLI.",
        );
      }
      return;
    }

    if (tab === "remote") {
      const draft = buildRemoteDraft(false);
      const urlCheck = checkClientEndpointUrl(draft.endpointUrl ?? "", {
        allowWs: remotePreset === "openclaw" && openclawMode === "ws",
      });
      if (!urlCheck.ok) {
        setSubmitError(urlCheck.error);
        return;
      }
      if (remotePreset === "hermes" && hermesProfileError) {
        setSubmitError(hermesProfileError);
        return;
      }
      try {
        finishCreate(
          (await onCreateAgent({
            name: draft.name,
            slug: slugifyAgentName(draft.name),
            description: draft.description,
            driver: draft.driver,
            executionLocality: "remote_http",
            authMode: draft.authMode,
            endpointUrl: draft.endpointUrl,
            remoteConfig: draft.remoteConfig,
            outboundSecret: draft.outboundSecret,
            grantBotIds: selectedBotIds,
            issueCallbackToken: true,
          })) ?? undefined,
        );
      } catch (err) {
        setSubmitError(
          err instanceof Error
            ? err.message
            : "Could not connect remote agent.",
        );
      }
      return;
    }

    if (!manifestValidation.ok) {
      setSubmitError(manifestValidation.error);
      return;
    }
    const parsed = manifestValidation.parsed;
    const localObj =
      parsed.local && typeof parsed.local === "object"
        ? (parsed.local as Record<string, unknown>)
        : null;
    const spawnObj =
      localObj?.spawn && typeof localObj.spawn === "object"
        ? (localObj.spawn as Record<string, unknown>)
        : null;
    const worktreeObj =
      localObj?.worktree && typeof localObj.worktree === "object"
        ? (localObj.worktree as Record<string, unknown>)
        : null;
    const remoteObj =
      parsed.remote && typeof parsed.remote === "object"
        ? (parsed.remote as Record<string, unknown>)
        : null;
    const endpointUrl =
      typeof remoteObj?.defaultBaseUrl === "string"
        ? remoteObj.defaultBaseUrl
        : undefined;
    const isRemote =
      manifestValidation.locality === "remote_http" || Boolean(endpointUrl);

    const commandConfig: BackgroundAgentCommandConfig | undefined =
      !isRemote && (spawnObj || worktreeObj)
        ? {
            ...(typeof spawnObj?.command === "string"
              ? { command: spawnObj.command }
              : {}),
            ...(Array.isArray(spawnObj?.args)
              ? {
                  args: spawnObj.args.filter(
                    (a): a is string => typeof a === "string",
                  ),
                }
              : {}),
            ...(Array.isArray(spawnObj?.envAllowlist)
              ? {
                  envAllowlist: spawnObj.envAllowlist.filter(
                    (k): k is string => typeof k === "string",
                  ),
                }
              : {}),
            ...(typeof worktreeObj?.defaultEnabled === "boolean"
              ? { worktreeEnabled: worktreeObj.defaultEnabled }
              : {}),
          }
        : undefined;

    const remoteConfig: BackgroundAgentRemoteConfig | undefined =
      isRemote &&
      remoteObj?.endpoints &&
      typeof remoteObj.endpoints === "object"
        ? {
            endpoints:
              remoteObj.endpoints as BackgroundAgentRemoteConfig["endpoints"],
          }
        : undefined;

    const capabilities =
      parsed.capabilities && typeof parsed.capabilities === "object"
        ? (parsed.capabilities as Partial<DriverCapabilities>)
        : undefined;

    try {
      finishCreate(
        (await onCreateAgent({
          name: manifestValidation.name,
          slug: manifestValidation.id,
          manifestId: manifestValidation.id,
          description:
            typeof parsed.description === "string" ? parsed.description : "",
          driver: manifestValidation.driver as BackgroundAgentDriverId,
          executionLocality: isRemote ? "remote_http" : "local_host",
          authMode: isRemote ? "api_key" : "none",
          endpointUrl: endpointUrl ?? null,
          ...(commandConfig ? { commandConfig } : {}),
          ...(remoteConfig ? { remoteConfig } : {}),
          ...(capabilities ? { capabilities } : {}),
          grantBotIds: selectedBotIds,
          issueCallbackToken: true,
        })) ?? undefined,
      );
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Could not import manifest.",
      );
    }
  };

  const canSubmitLocal = Boolean(pickedBinary || initialTemplate?.local);

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="gap-0 overflow-hidden rounded-[22px] p-0 data-[side=right]:w-[min(calc(100vw-16px),500px)] data-[side=right]:sm:max-w-[500px]"
        data-slot="add-agent-sheet"
        side="right"
        variant="inset"
      >
        <SheetHeader className="shrink-0 gap-3 border-hairline border-b px-5 pt-4 pb-3.5">
          <SheetTitle className="pr-10 font-semibold text-[16px] tracking-[-0.015em]">
            {createdResult ? "Agent connected" : "Add agent"}
          </SheetTitle>
          {!createdResult ? (
            <SegmentedTabs
              aria-label="Connection type"
              fullWidth
              onValueChange={(next) => {
                setTab(next);
                setSubmitError(null);
              }}
              options={[
                { value: "local", label: "Local CLI" },
                { value: "remote", label: "Remote / Cloud" },
                { value: "manifest", label: "Custom Manifest" },
              ]}
              size="sm"
              value={tab}
            />
          ) : null}
        </SheetHeader>

        {createdResult?.callbackToken ? (
          <CreatedConfirmationBody
            callbackToken={createdResult.callbackToken}
            createdAgent={createdResult.agent}
            onDone={() => onOpenChange(false)}
            template={initialTemplate}
          />
        ) : (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              {tab === "local" ? (
                <AddLocalCliPanel
                  bots={bots}
                  detectScope={detectScope}
                  detected={detected}
                  onSelectLocalId={setSelectedLocalId}
                  onToggleBot={toggleBot}
                  onWorkspaceChange={setWorkspace}
                  onWorktreeChange={setWorktreeEnabled}
                  pickedBinary={pickedBinary}
                  selectedBotIds={selectedBotIds}
                  templateManifest={initialTemplate}
                  workspace={workspace}
                  worktreeEnabled={worktreeEnabled}
                />
              ) : null}

              {tab === "remote" ? (
                <AddRemoteGatewayPanel
                  a2aDiscovered={a2aDiscovered}
                  a2aToken={a2aToken}
                  a2aUrl={a2aUrl}
                  hermesKey={hermesKey}
                  hermesProfile={hermesProfile}
                  hermesProfileError={hermesProfileError}
                  hermesUrl={hermesUrl}
                  onA2aTokenChange={setA2aToken}
                  onA2aUrlChange={(val) => {
                    setA2aUrl(val);
                    setA2aDiscovered(false);
                  }}
                  onDiscoverA2a={() => void handleTestRemote(true)}
                  onHermesKeyChange={setHermesKey}
                  onHermesProfileChange={setHermesProfile}
                  onHermesUrlChange={setHermesUrl}
                  onOpenclawAgentIdChange={setOpenclawAgentId}
                  onOpenclawModeChange={(mode) => {
                    setOpenclawMode(mode);
                    setOpenclawUrl("");
                  }}
                  onOpenclawTokenChange={setOpenclawToken}
                  onOpenclawUrlChange={setOpenclawUrl}
                  onPresetChange={(preset) => {
                    setRemotePreset(preset);
                    setRemoteTestResult(null);
                  }}
                  openclawAgentId={openclawAgentId}
                  openclawMode={openclawMode}
                  openclawToken={openclawToken}
                  openclawUrl={openclawUrl}
                  probing={probing}
                  remotePreset={remotePreset}
                  remoteTestResult={remoteTestResult}
                  templateManifest={initialTemplate}
                />
              ) : null}

              {tab === "manifest" ? (
                <AddManifestPanel
                  manifestMode={manifestMode}
                  manifestText={manifestText}
                  manifestValidation={manifestValidation}
                  onManifestModeChange={setManifestMode}
                  onManifestTextChange={setManifestText}
                  registryManifests={registryManifests}
                />
              ) : null}

              {submitError ? (
                <div
                  className="flex items-start gap-2 rounded-[10px] border border-destructive/30 bg-[color-mix(in_oklab,var(--destructive)_11%,var(--card))] px-3 py-2.5 text-[12px] text-destructive"
                  role="alert"
                >
                  <IconAlertTriangle
                    className="mt-0.5 size-4 shrink-0"
                    stroke={1.75}
                  />
                  <span>{submitError}</span>
                </div>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center justify-between gap-2 border-hairline border-t bg-popover px-5 py-3 max-md:pb-[var(--safe-bottom-snug)]">
              <Button
                disabled={submitting}
                onClick={() => onOpenChange(false)}
                size="sm"
                type="button"
                variant="ghost"
              >
                Cancel
              </Button>

              <div className="flex items-center gap-2">
                {tab === "local" ? (
                  <Button
                    disabled={rescanning || submitting}
                    onClick={onRescanLocal}
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    <IconRefresh
                      className={cn(
                        "size-3.5",
                        rescanning && "animate-spin motion-reduce:animate-none",
                      )}
                      stroke={1.75}
                    />
                    {rescanning ? "Scanning…" : "Re-scan"}
                  </Button>
                ) : tab === "remote" ? (
                  <Button
                    disabled={probing || submitting}
                    onClick={() => void handleTestRemote(false)}
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    {probing ? "Testing…" : "Test connection"}
                  </Button>
                ) : null}

                <Button
                  disabled={
                    submitting ||
                    (tab === "local" && !canSubmitLocal) ||
                    (tab === "manifest" && !manifestValidation.ok)
                  }
                  onClick={() => void handlePrimarySubmit()}
                  size="sm"
                  type="button"
                  variant="default"
                >
                  {submitting
                    ? "Connecting…"
                    : tab === "local"
                      ? "Verify & Connect"
                      : tab === "remote"
                        ? "Connect"
                        : "Import & Connect"}
                </Button>
              </div>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function CreatedConfirmationBody({
  createdAgent,
  callbackToken,
  template,
  onDone,
}: {
  createdAgent: BackgroundAgent;
  callbackToken: string;
  template: BackgroundAgentManifest | null;
  onDone: () => void;
}) {
  const mcpUrl = mcpCallbackUrl(createdAgent.id);
  const snippet = buildPostCreateSnippet(
    createdAgent,
    callbackToken,
    mcpUrl,
    template,
  );

  return (
    <>
      <div
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4"
        data-slot="agent-created-confirmation"
      >
        <div className="flex items-start gap-2.5 rounded-[10px] border border-success/25 bg-[color-mix(in_oklab,var(--success)_11%,var(--card))] px-3 py-2.5 text-[12px] text-[color-mix(in_oklab,var(--success)_74%,var(--foreground))] dark:text-success">
          <IconCheck className="mt-0.5 size-4 shrink-0" stroke={2} />
          <div className="min-w-0 flex-1">
            <strong className="font-semibold">{createdAgent.name}</strong> is
            connected. Copy the one-time callback token below — it will not be
            shown again.
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-[12px] text-foreground">
              MCP callback URL
            </span>
            <Button
              onClick={() => void copyToClipboard(mcpUrl, "MCP callback URL")}
              size="xs"
              type="button"
              variant="secondary"
            >
              <IconCopy className="size-3" stroke={1.75} />
              Copy URL
            </Button>
          </div>
          <code className="block break-all rounded-md border border-hairline bg-background px-2.5 py-2 font-mono text-[11px] text-foreground select-all">
            {mcpUrl}
          </code>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-[12px] text-foreground">
              One-time callback token
            </span>
            <Button
              onClick={() =>
                void copyToClipboard(callbackToken, "callback token")
              }
              size="xs"
              type="button"
              variant="secondary"
            >
              <IconCopy className="size-3" stroke={1.75} />
              Copy token
            </Button>
          </div>
          <code className="block break-all rounded-md border border-hairline bg-background px-2.5 py-2 font-mono text-[11px] text-foreground select-all">
            {callbackToken}
          </code>
        </div>

        <div className="rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-medium text-[11px] text-muted-foreground">
              {snippet.title}
            </span>
            <Button
              onClick={() =>
                void copyToClipboard(snippet.content, "MCP setup snippet")
              }
              size="xs"
              type="button"
              variant="secondary"
            >
              <IconCopy className="size-3" stroke={1.75} />
              Copy snippet
            </Button>
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-[1.5] text-foreground">
            {snippet.content}
          </pre>
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-hairline border-t bg-popover px-5 py-3 max-md:pb-[var(--safe-bottom-snug)]">
        <Button onClick={onDone} size="sm" type="button" variant="default">
          Done
        </Button>
      </div>
    </>
  );
}
