import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconRefresh,
  IconShieldCheck,
} from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { SURFACE_CARD_CLASSES } from "@/components/layout/page-parts";
import {
  GlassSwitch,
  PrimaryButton,
  SecondaryGlassButton,
  SegmentedTabs,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import {
  type BackgroundAgentCommandConfig,
  type BackgroundAgentDriverId,
  type BackgroundAgentManifest,
  type BackgroundAgentRemoteConfig,
  type CreateBackgroundAgentInput,
  checkClientEndpointUrl,
  type DetectedLocalAgent,
  type DriverCapabilities,
  type DriverProbeResult,
  driverTransportLabel,
  FALLBACK_REGISTRY_MANIFESTS,
  OFFICIAL_ACP_REGISTRY_PREFIX,
  type ProbeDraftInput,
  slugifyAgentName,
  validateBackgroundAgentManifest,
  validateHermesProfile,
} from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import { AgentMarkPlate, BgStatusPill, TransportChip } from "./bg-parts";
import type { GrantableBot } from "./bot-grants-popover";

export type AddSheetTab = "local" | "remote" | "manifest";
type RemotePreset = "hermes" | "openclaw" | "a2a";

const DEFAULT_MANIFEST_JSON = JSON.stringify(
  FALLBACK_REGISTRY_MANIFESTS[0],
  null,
  2,
);

const DEFAULT_WORKSPACES = [
  "~/workspace",
  "~/workspace/botos",
  "~/workspace/docs",
] as const;

export interface AddAgentSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: AddSheetTab;
  initialManifestJson?: string | null;
  edition?: "personal" | "team";
  detected: readonly DetectedLocalAgent[];
  bots: readonly GrantableBot[];
  registryManifests: readonly BackgroundAgentManifest[];
  submitting?: boolean;
  probing?: boolean;
  rescanning?: boolean;
  onRescanLocal: () => void;
  onProbeDraft: (input: ProbeDraftInput) => Promise<DriverProbeResult>;
  onCreateAgent: (input: CreateBackgroundAgentInput) => Promise<void>;
}

function copySnippet(text: string, label: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => {});
  }
  toast.add({ title: `Copied ${label}`, type: "info" });
}

/**
 * Guided `+ Add Background Agent` Inset Sheet (`SheetContent variant="inset"` `rounded-[22px]`).
 *
 * 3 tabs:
 * - `Local CLI` (auto-detected binaries, workspace selector, isolated worktree switch, Bot grant pills pre-checked in personal edition)
 * - `Remote / Cloud` (Hermes `:8642` + `/p/<profile>` YAML, OpenClaw WS `:18789` pairing / `"transport": "streamable-http"` MCP JSON, A2A discovery + live Test)
 * - `Custom Manifest` (live JSON + client-side SSRF URL & banned secret guard + ACP Registry import)
 */
export function AddAgentSheet({
  open,
  onOpenChange,
  initialTab = "local",
  initialManifestJson = null,
  edition = "personal",
  detected,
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

  // Local CLI tab state
  const [selectedLocalId, setSelectedLocalId] = useState<string>(
    detected[0]?.id ?? "",
  );
  const [workspace, setWorkspace] = useState<string>(DEFAULT_WORKSPACES[0]);
  const [worktreeEnabled, setWorktreeEnabled] = useState<boolean>(true);
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>(() =>
    edition === "personal" ? bots.map((b) => b.id) : [],
  );

  // Remote / Cloud tab state
  const [remotePreset, setRemotePreset] = useState<RemotePreset>("hermes");
  const [hermesUrl, setHermesUrl] = useState("https://ops.internal:8642");
  const [hermesProfile, setHermesProfile] = useState("ops");
  const [hermesKey, setHermesKey] = useState("");
  const [openclawMode, setOpenclawMode] = useState<"ws" | "http">("ws");
  const [openclawUrl, setOpenclawUrl] = useState(
    "wss://mac-studio.tailnet:18789",
  );
  const [openclawAgentId, setOpenclawAgentId] = useState("main");
  const [openclawToken, setOpenclawToken] = useState("");
  const [a2aUrl, setA2aUrl] = useState("https://agents.internal.dev");
  const [a2aToken, setA2aToken] = useState("");
  const [a2aDiscovered, setA2aDiscovered] = useState(false);
  const [remoteTestResult, setRemoteTestResult] = useState<{
    tone: "success" | "warning" | "error";
    text: string;
  } | null>(null);

  // Custom Manifest tab state
  const [manifestMode, setManifestMode] = useState<"editor" | "browse">(
    "editor",
  );
  const [manifestText, setManifestText] = useState<string>(
    initialManifestJson ?? DEFAULT_MANIFEST_JSON,
  );
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Sync external tab / preloaded manifest when sheet opens
  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setSubmitError(null);
    setRemoteTestResult(null);
    if (initialManifestJson) {
      setManifestText(initialManifestJson);
      setManifestMode("editor");
    }
  }, [open, initialTab, initialManifestJson]);

  // Pre-check Bots in personal edition when bots load (opt-out in personal, opt-in in team).
  useEffect(() => {
    if (!open) return;
    if (edition === "personal" && bots.length > 0) {
      setSelectedBotIds((prev) =>
        prev.length === 0 ? bots.map((b) => b.id) : prev,
      );
    }
  }, [open, edition, bots]);

  useEffect(() => {
    if (
      detected.length > 0 &&
      !detected.some((d) => d.id === selectedLocalId)
    ) {
      setSelectedLocalId(detected[0]?.id ?? "");
    }
  }, [detected, selectedLocalId]);

  const pickedBinary =
    detected.find((b) => b.id === selectedLocalId) ?? detected[0] ?? null;

  const catalogItems =
    registryManifests.length > 0
      ? registryManifests
      : FALLBACK_REGISTRY_MANIFESTS;

  const manifestValidation = useMemo(
    () => validateBackgroundAgentManifest(manifestText),
    [manifestText],
  );

  const hermesProfileError = useMemo(
    () => validateHermesProfile(hermesProfile),
    [hermesProfile],
  );

  const effectiveHermesPrefix = useMemo(() => {
    const clean = hermesUrl.trim().replace(/\/$/, "");
    const p = hermesProfile.trim();
    return p ? `${clean}/p/${p}` : clean;
  }, [hermesUrl, hermesProfile]);

  const callbackBaseUrl =
    typeof window !== "undefined" &&
    window.location?.origin &&
    window.location.origin !== "null"
      ? window.location.origin
      : "https://supabots.local";

  const hermesYamlSnippet = useMemo(() => {
    const p = hermesProfile.trim() || "default";
    const slug = slugifyAgentName(`hermes-${p}`);
    return `# ~/.hermes/profiles/${p}/config.yaml
mcp_servers:
  supabots:
    url: "${callbackBaseUrl}/api/background-agents/mcp/connections/bga_${slug}"
    headers:
      Authorization: "Bearer obot_bga_<generated_on_connect>"
    identity_header:
      name: "X-Hermes-Profile"
      value_from: "profile"`;
  }, [callbackBaseUrl, hermesProfile]);

  const openclawMcpSnippet = useMemo(
    () => `openclaw mcp set supabots '{
  "url": "${callbackBaseUrl}/api/background-agents/mcp/connections/bga_openclaw",
  "transport": "streamable-http",
  "headers": { "Authorization": "Bearer obot_bga_<generated_on_connect>" },
  "connectionTimeoutMs": 5000,
  "requestTimeoutMs": 20000
}'`,
    [callbackBaseUrl],
  );

  const toggleBot = (botId: string) => {
    setSelectedBotIds((prev) =>
      prev.includes(botId)
        ? prev.filter((id) => id !== botId)
        : [...prev, botId],
    );
  };

  const buildRemoteDraft = (): ProbeDraftInput & {
    name: string;
    description: string;
  } => {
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
        remoteConfig: {
          ...(profile ? { profile } : {}),
          transportMode: "sse",
        },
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
      endpointUrl: a2aUrl.trim(),
      authMode: a2aToken.trim() ? "service_token" : "none",
      outboundSecret: a2aToken.trim() || undefined,
      remoteConfig: {
        transportMode: "a2a",
      },
    };
  };

  const handleTestRemote = async (): Promise<boolean> => {
    setSubmitError(null);
    if (remotePreset === "a2a") {
      setA2aDiscovered(false);
    }
    const draft = buildRemoteDraft();
    const urlCheck = checkClientEndpointUrl(draft.endpointUrl ?? "", {
      allowWs: remotePreset === "openclaw" && openclawMode === "ws",
    });
    if (!urlCheck.ok) {
      setRemoteTestResult({ tone: "error", text: urlCheck.error });
      return false;
    }
    if (remotePreset === "hermes" && hermesProfileError) {
      setRemoteTestResult({ tone: "error", text: hermesProfileError });
      return false;
    }

    try {
      const result = await onProbeDraft(draft);
      if (result.ok) {
        if (remotePreset === "a2a") {
          setA2aDiscovered(true);
        }
        setRemoteTestResult({
          tone: "success",
          text:
            result.message ??
            `Connected${result.latencyMs ? ` · ${result.latencyMs}ms` : ""}${result.version ? ` · ${result.version}` : ""}`,
        });
        return true;
      }
      if (result.status === "pending_pairing") {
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
      return false;
    } catch (err) {
      setRemoteTestResult({
        tone: "error",
        text: err instanceof Error ? err.message : "Connection test failed.",
      });
      return false;
    }
  };

  const handlePrimarySubmit = async () => {
    setSubmitError(null);

    if (tab === "local") {
      if (!pickedBinary) {
        setSubmitError(
          "No local CLI binary selected. Re-scan or use Custom Manifest.",
        );
        return;
      }
      try {
        await onCreateAgent({
          name: pickedBinary.name,
          slug: slugifyAgentName(pickedBinary.manifestId || pickedBinary.name),
          manifestId: pickedBinary.manifestId,
          description: pickedBinary.authHint,
          driver: pickedBinary.driver,
          executionLocality: "local_host",
          authMode: "consumer_oauth",
          visibility: "private",
          commandConfig: {
            command: pickedBinary.command,
            args: pickedBinary.args,
            allowedWorkspaces: workspace.trim() ? [workspace.trim()] : [],
            defaultWorkspace: workspace.trim() || undefined,
            worktreeEnabled,
          },
          grantBotIds: selectedBotIds,
          issueCallbackToken: true,
        });
        onOpenChange(false);
      } catch (err) {
        setSubmitError(
          err instanceof Error ? err.message : "Could not connect local CLI.",
        );
      }
      return;
    }

    if (tab === "remote") {
      const draft = buildRemoteDraft();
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
        await onCreateAgent({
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
        });
        onOpenChange(false);
      } catch (err) {
        setSubmitError(
          err instanceof Error
            ? err.message
            : "Could not connect remote agent.",
        );
      }
      return;
    }

    // Custom Manifest tab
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

    const endpointsObj =
      remoteObj?.endpoints && typeof remoteObj.endpoints === "object"
        ? (remoteObj.endpoints as Record<string, unknown>)
        : null;
    const remoteConfig: BackgroundAgentRemoteConfig | undefined =
      isRemote && endpointsObj ? { endpoints: endpointsObj } : undefined;

    const capabilities =
      parsed.capabilities && typeof parsed.capabilities === "object"
        ? (parsed.capabilities as Partial<DriverCapabilities>)
        : undefined;

    try {
      await onCreateAgent({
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
      });
      onOpenChange(false);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : "Could not import manifest.",
      );
    }
  };

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="gap-0 overflow-hidden rounded-[22px] p-0 data-[side=right]:w-[min(calc(100vw-16px),500px)] data-[side=right]:sm:max-w-[500px]"
        data-slot="add-agent-sheet"
        side="right"
        variant="inset"
      >
        <SheetHeader className="shrink-0 gap-3.5 border-hairline border-b px-5 pt-4.5 pb-3.5">
          <SheetTitle className="pr-10 font-semibold text-[18px] tracking-[-0.02em]">
            Add background agent
          </SheetTitle>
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
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {tab === "local" ? (
            <>
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="font-semibold text-[12.5px] text-foreground">
                    Detected on this machine
                  </span>
                  <span className="text-[11.5px] tabular-nums text-muted-foreground">
                    {detected.length}{" "}
                    {detected.length === 1 ? "binary" : "binaries"} found
                  </span>
                </div>

                {detected.length === 0 ? (
                  <div className="liquid-inset rounded-[12px] p-3.5 text-[12.5px] text-muted-foreground">
                    No supported local CLIs detected yet. Click{" "}
                    <strong className="text-foreground">Re-scan</strong> or
                    switch to{" "}
                    <strong className="text-foreground">Custom Manifest</strong>
                    .
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {detected.map((bin) => {
                      const pressed = pickedBinary?.id === bin.id;
                      const cmdLine = [bin.command, ...bin.args]
                        .filter(Boolean)
                        .join(" ");
                      return (
                        <button
                          aria-pressed={pressed}
                          className={SURFACE_CARD_CLASSES.option}
                          key={bin.id}
                          onClick={() => setSelectedLocalId(bin.id)}
                          type="button"
                        >
                          <AgentMarkPlate
                            mark={bin.mark ?? bin.manifestId}
                            name={bin.name}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-[13px] text-foreground">
                                {bin.name}
                              </span>
                              {bin.version ? (
                                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                                  {bin.version}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                              {bin.binaryPath} · {cmdLine}
                            </p>
                          </div>
                          {bin.authStatus === "ready" ? (
                            <BgStatusPill dot tone="success">
                              Signed in
                            </BgStatusPill>
                          ) : (
                            <BgStatusPill dot tone="warning">
                              Needs login
                            </BgStatusPill>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {pickedBinary ? (
                pickedBinary.authStatus !== "ready" ? (
                  <div className="flex items-start justify-between gap-2.5 rounded-[12px] border border-warning/30 bg-[color-mix(in_oklab,var(--warning)_13%,transparent)] px-3 py-2.5 text-[12px] text-[color-mix(in_oklab,var(--warning)_66%,var(--foreground))] dark:text-warning">
                    <div className="min-w-0 flex-1 leading-[1.45]">
                      <strong>{pickedBinary.name} needs sign-in first.</strong>{" "}
                      {pickedBinary.authHint}
                    </div>
                    <SecondaryGlassButton
                      className="h-7 px-2.5 text-[11.5px]"
                      icon={<IconCopy className="size-3" />}
                      onClick={() =>
                        copySnippet(
                          pickedBinary.loginCommand ??
                            `${pickedBinary.command} login`,
                          "login command",
                        )
                      }
                      size="sm"
                    >
                      Copy cmd
                    </SecondaryGlassButton>
                  </div>
                ) : (
                  <div className="flex items-start gap-2 rounded-[12px] border border-success/25 bg-[color-mix(in_oklab,var(--success)_12%,transparent)] px-3 py-2.5 text-[12px] leading-[1.45] text-[color-mix(in_oklab,var(--success)_74%,var(--foreground))] dark:text-success">
                    <IconShieldCheck
                      className="mt-0.5 size-4 shrink-0"
                      stroke={1.9}
                    />
                    <span>
                      <strong>Auth verified:</strong> {pickedBinary.authHint}.
                      Ephemeral SupaBots callback MCP is injected automatically
                      on <code className="font-mono">session/new</code>.
                    </span>
                  </div>
                )
              ) : null}

              {/* Allowed workspace */}
              <div className="flex flex-col gap-1.5">
                <label
                  className="font-medium text-[12.5px] text-foreground"
                  htmlFor="bg-local-workspace"
                >
                  Allowed workspace
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {DEFAULT_WORKSPACES.map((ws) => (
                    <button
                      aria-pressed={workspace === ws}
                      className={cn(
                        "inline-flex h-7 cursor-pointer items-center rounded-full border px-2.5 font-mono text-[11.5px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
                        workspace === ws
                          ? "border-transparent bg-foreground text-background"
                          : "border-hairline bg-inset text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                      )}
                      key={ws}
                      onClick={() => setWorkspace(ws)}
                      type="button"
                    >
                      {ws}
                    </button>
                  ))}
                </div>
                <Input
                  className="h-9 font-mono text-[12.5px]"
                  id="bg-local-workspace"
                  onChange={(e) => setWorkspace(e.target.value)}
                  placeholder="~/workspace/my-repo"
                  value={workspace}
                />
                <span className="text-[11.5px] text-muted-foreground">
                  Spawned CLI processes are confined to this path with a
                  stripped env allowlist.
                </span>
              </div>

              {/* Worktree toggle */}
              <div className="liquid-inset flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="font-medium text-[12.5px] text-foreground">
                    Isolated Git worktree per task
                  </div>
                  <p className="text-[11.5px] text-muted-foreground">
                    Prevents parallel background runs from colliding on
                    uncommitted edits.
                  </p>
                </div>
                <GlassSwitch
                  aria-label="Isolated Git worktree per task"
                  checked={worktreeEnabled}
                  onCheckedChange={setWorktreeEnabled}
                  size="sm"
                />
              </div>

              {/* Bot grant checkboxes (pre-checked in personal edition!) */}
              <div className="flex flex-col gap-1.5">
                <span className="font-medium text-[12.5px] text-foreground">
                  Allow these Bots to message{" "}
                  {pickedBinary?.name ?? "this agent"}
                </span>
                {bots.length === 0 ? (
                  <p className="text-[12px] text-muted-foreground">
                    You can assign Bots anytime from the Connected Workers row.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {bots.map((bot) => {
                      const checked = selectedBotIds.includes(bot.id);
                      return (
                        <button
                          aria-pressed={checked}
                          className={cn(
                            "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border pr-3 pl-1.5 font-medium text-[12px] outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
                            checked
                              ? "border-transparent bg-foreground text-background"
                              : "border-hairline bg-inset text-muted-foreground hover:bg-surface-hover hover:text-foreground",
                          )}
                          key={bot.id}
                          onClick={() => toggleBot(bot.id)}
                          type="button"
                        >
                          <span aria-hidden="true" className="inline-flex">
                            <AbstractAvatar
                              avatarDesign={bot.avatarDesign}
                              botId={bot.id}
                              name={bot.name}
                              seed={bot.avatarSeed}
                              size={18}
                            />
                          </span>
                          <span>{bot.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
                <span className="text-[11.5px] text-muted-foreground">
                  Consumer OAuth sign-ins stay strictly private to your account
                  (enforced by DB policy).
                </span>
              </div>
            </>
          ) : null}

          {tab === "remote" ? (
            <>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    {
                      id: "hermes",
                      name: "Hermes",
                      sub: "Gateway :8642 + /p/<profile>",
                      mark: "server",
                    },
                    {
                      id: "openclaw",
                      name: "OpenClaw",
                      sub: "WS :18789 or /v1/responses",
                      mark: "cpu",
                    },
                    {
                      id: "a2a",
                      name: "A2A Server",
                      sub: "agent-card.json discovery",
                      mark: "plug",
                    },
                  ] as const
                ).map((preset) => (
                  <button
                    aria-pressed={remotePreset === preset.id}
                    className={cn(
                      SURFACE_CARD_CLASSES.option,
                      "flex-col items-start gap-1.5 p-2.5",
                    )}
                    key={preset.id}
                    onClick={() => {
                      setRemotePreset(preset.id);
                      setRemoteTestResult(null);
                    }}
                    type="button"
                  >
                    <AgentMarkPlate
                      mark={preset.mark}
                      name={preset.name}
                      size="sm"
                    />
                    <div className="w-full min-w-0">
                      <div className="truncate font-semibold text-[12px] text-foreground">
                        {preset.name}
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-muted-foreground leading-[1.35]">
                        {preset.sub}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {remotePreset === "hermes" ? (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1">
                    <label
                      className="font-medium text-[12.5px] text-foreground"
                      htmlFor="bg-hermes-url"
                    >
                      Gateway URL
                    </label>
                    <Input
                      className="h-9 font-mono text-[12.5px]"
                      id="bg-hermes-url"
                      onChange={(e) => setHermesUrl(e.target.value)}
                      placeholder="https://ops.internal:8642"
                      value={hermesUrl}
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1.3fr]">
                    <div className="flex flex-col gap-1">
                      <label
                        className="flex items-center justify-between font-medium text-[12.5px] text-foreground"
                        htmlFor="bg-hermes-profile"
                      >
                        <span>Profile</span>
                        <span className="font-normal text-[11px] text-muted-foreground">
                          Optional
                        </span>
                      </label>
                      <Input
                        className="h-9 font-mono text-[12.5px]"
                        id="bg-hermes-profile"
                        onChange={(e) => setHermesProfile(e.target.value)}
                        placeholder="ops"
                        value={hermesProfile}
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label
                        className="font-medium text-[12.5px] text-foreground"
                        htmlFor="bg-hermes-key"
                      >
                        API_SERVER_KEY
                      </label>
                      <Input
                        className="h-9 font-mono text-[12.5px]"
                        id="bg-hermes-key"
                        onChange={(e) => setHermesKey(e.target.value)}
                        placeholder="Profile Bearer secret (≥16 chars)"
                        type="password"
                        value={hermesKey}
                      />
                    </div>
                  </div>

                  {hermesProfileError ? (
                    <p className="text-[12px] text-destructive" role="alert">
                      {hermesProfileError}
                    </p>
                  ) : (
                    <p className="text-[11.5px] text-muted-foreground">
                      Effective route:{" "}
                      <code className="font-mono text-foreground">
                        {effectiveHermesPrefix}/v1/runs
                      </code>{" "}
                      (profile-scoped Bearer auth).
                    </p>
                  )}

                  <div className="liquid-inset rounded-[12px] border border-hairline p-3">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="font-medium text-[11.5px] text-muted-foreground">
                        SupaBots MCP Callback YAML (bidirectional reply &amp;
                        ask)
                      </span>
                      <SecondaryGlassButton
                        className="h-6 px-2 text-[11px]"
                        icon={<IconCopy className="size-3" />}
                        onClick={() =>
                          copySnippet(hermesYamlSnippet, "Hermes YAML")
                        }
                        size="sm"
                      >
                        Copy YAML
                      </SecondaryGlassButton>
                    </div>
                    <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-[1.5] text-foreground">
                      {hermesYamlSnippet}
                    </pre>
                  </div>
                </div>
              ) : null}

              {remotePreset === "openclaw" ? (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[12.5px] text-foreground">
                      Transport
                    </span>
                    <SegmentedTabs
                      aria-label="OpenClaw transport mode"
                      onValueChange={(next) => {
                        setOpenclawMode(next);
                        setOpenclawUrl(
                          next === "ws"
                            ? "wss://mac-studio.tailnet:18789"
                            : "https://mac-studio.tailnet:18789/v1/responses",
                        );
                      }}
                      options={[
                        { value: "ws", label: "WS :18789 Pairing" },
                        { value: "http", label: "HTTP /v1/responses" },
                      ]}
                      size="sm"
                      value={openclawMode}
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <label
                      className="font-medium text-[12.5px] text-foreground"
                      htmlFor="bg-openclaw-url"
                    >
                      Gateway endpoint
                    </label>
                    <Input
                      className="h-9 font-mono text-[12.5px]"
                      id="bg-openclaw-url"
                      onChange={(e) => setOpenclawUrl(e.target.value)}
                      value={openclawUrl}
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1.4fr]">
                    <div className="flex flex-col gap-1">
                      <label
                        className="font-medium text-[12.5px] text-foreground"
                        htmlFor="bg-openclaw-agent"
                      >
                        Agent ID
                      </label>
                      <Input
                        className="h-9 font-mono text-[12.5px]"
                        id="bg-openclaw-agent"
                        onChange={(e) => setOpenclawAgentId(e.target.value)}
                        placeholder="main"
                        value={openclawAgentId}
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label
                        className="font-medium text-[12.5px] text-foreground"
                        htmlFor="bg-openclaw-token"
                      >
                        Gateway token
                      </label>
                      <Input
                        className="h-9 font-mono text-[12.5px]"
                        id="bg-openclaw-token"
                        onChange={(e) => setOpenclawToken(e.target.value)}
                        placeholder="Paste OpenClaw gateway token"
                        type="password"
                        value={openclawToken}
                      />
                    </div>
                  </div>

                  {openclawMode === "ws" ? (
                    <div className="liquid-inset flex items-start justify-between gap-2.5 rounded-[12px] border border-hairline p-3 text-[12px]">
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-foreground">
                          V3 Ed25519 Device Pairing
                        </div>
                        <p className="mt-0.5 text-muted-foreground">
                          On first connect, approve this device once on your
                          OpenClaw host:
                        </p>
                        <code className="mt-1 block font-mono text-[11px] text-foreground">
                          openclaw devices list &amp;&amp; openclaw devices
                          approve &lt;requestId&gt;
                        </code>
                      </div>
                      <SecondaryGlassButton
                        className="h-6 px-2 text-[11px]"
                        onClick={() =>
                          copySnippet(
                            "openclaw devices list && openclaw devices approve ",
                            "pairing command",
                          )
                        }
                        size="sm"
                      >
                        Copy
                      </SecondaryGlassButton>
                    </div>
                  ) : (
                    <div className="liquid-inset rounded-[12px] border border-hairline p-3 text-[12px] text-muted-foreground">
                      Zero-pairing SSE mode using{" "}
                      <code className="font-mono text-foreground">
                        x-openclaw-session-key:
                        supabots:&lt;bot&gt;:&lt;thread&gt;
                      </code>{" "}
                      and Bearer auth.
                    </div>
                  )}

                  <div className="liquid-inset rounded-[12px] border border-hairline p-3">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="font-medium text-[11.5px] text-muted-foreground">
                        OpenClaw Streamable HTTP MCP callback setup
                      </span>
                      <SecondaryGlassButton
                        className="h-6 px-2 text-[11px]"
                        icon={<IconCopy className="size-3" />}
                        onClick={() =>
                          copySnippet(
                            openclawMcpSnippet,
                            "OpenClaw MCP snippet",
                          )
                        }
                        size="sm"
                      >
                        Copy cmd
                      </SecondaryGlassButton>
                    </div>
                    <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-[1.5] text-foreground">
                      {openclawMcpSnippet}
                    </pre>
                  </div>
                </div>
              ) : null}

              {remotePreset === "a2a" ? (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1">
                    <label
                      className="font-medium text-[12.5px] text-foreground"
                      htmlFor="bg-a2a-url"
                    >
                      A2A server base URL
                    </label>
                    <div className="flex items-center gap-2">
                      <Input
                        className="h-9 flex-1 font-mono text-[12.5px]"
                        id="bg-a2a-url"
                        onChange={(e) => {
                          setA2aUrl(e.target.value);
                          setA2aDiscovered(false);
                        }}
                        placeholder="https://agent.example.com"
                        value={a2aUrl}
                      />
                      <SecondaryGlassButton
                        className="h-9 px-3 text-[12px]"
                        disabled={probing}
                        onClick={() => {
                          void handleTestRemote();
                        }}
                        size="sm"
                      >
                        Discover card
                      </SecondaryGlassButton>
                    </div>
                    <span className="text-[11.5px] text-muted-foreground">
                      Fetches{" "}
                      <code className="font-mono">
                        /.well-known/agent-card.json
                      </code>{" "}
                      with <code className="font-mono">A2A-Version: 1.0</code>{" "}
                      (v0.3 fallback).
                    </span>
                  </div>

                  {a2aDiscovered ? (
                    <div className="liquid-inset flex flex-col gap-1.5 rounded-[12px] p-3 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-foreground">
                          A2A Agent Card Ready
                        </strong>
                        <BgStatusPill dot tone="success">
                          A2A v1.0
                        </BgStatusPill>
                      </div>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        JSONRPC · SendStreamingMessage · PushNotifications (JWT)
                      </span>
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-1">
                    <label
                      className="flex items-center justify-between font-medium text-[12.5px] text-foreground"
                      htmlFor="bg-a2a-token"
                    >
                      <span>Bearer token</span>
                      <span className="font-normal text-[11px] text-muted-foreground">
                        Stored encrypted in Vault
                      </span>
                    </label>
                    <Input
                      className="h-9 font-mono text-[12.5px]"
                      id="bg-a2a-token"
                      onChange={(e) => setA2aToken(e.target.value)}
                      placeholder="Paste token from provider"
                      type="password"
                      value={a2aToken}
                    />
                  </div>
                </div>
              ) : null}

              {remoteTestResult ? (
                <div
                  className={cn(
                    "flex items-start gap-2 rounded-[12px] border px-3 py-2.5 text-[12px] leading-[1.45]",
                    remoteTestResult.tone === "success" &&
                      "border-success/25 bg-[color-mix(in_oklab,var(--success)_12%,transparent)] text-[color-mix(in_oklab,var(--success)_74%,var(--foreground))] dark:text-success",
                    remoteTestResult.tone === "warning" &&
                      "border-warning/30 bg-[color-mix(in_oklab,var(--warning)_13%,transparent)] text-[color-mix(in_oklab,var(--warning)_66%,var(--foreground))] dark:text-warning",
                    remoteTestResult.tone === "error" &&
                      "border-destructive/30 bg-[color-mix(in_oklab,var(--destructive)_12%,transparent)] text-destructive",
                  )}
                  role={remoteTestResult.tone === "error" ? "alert" : "status"}
                >
                  <span>{remoteTestResult.text}</span>
                </div>
              ) : null}
            </>
          ) : null}

          {tab === "manifest" ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SegmentedTabs
                  aria-label="Manifest source"
                  onValueChange={setManifestMode}
                  options={[
                    { value: "editor", label: "Paste agent.json" },
                    { value: "browse", label: "ACP Registry" },
                  ]}
                  size="sm"
                  value={manifestMode}
                />
                <span className="font-mono text-[11px] text-muted-foreground">
                  ACP v1 compatible
                </span>
              </div>

              {manifestMode === "browse" ? (
                <div className="flex flex-col gap-2">
                  <p className="text-[11.5px] text-muted-foreground">
                    Live catalog compatible with{" "}
                    <code className="font-mono">
                      {OFFICIAL_ACP_REGISTRY_PREFIX}v1/latest/registry.json
                    </code>
                    . Pick one to load its manifest:
                  </p>
                  {catalogItems.map((item) => (
                    <div
                      className="liquid-inset flex items-center gap-3 rounded-[12px] p-3"
                      key={item.id}
                    >
                      <AgentMarkPlate
                        mark={item.mark}
                        name={item.name}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <strong className="truncate text-[13px] text-foreground">
                            {item.name}
                          </strong>
                          <TransportChip>
                            {driverTransportLabel(item.driver)}
                          </TransportChip>
                        </div>
                        <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                          {item.description}
                        </p>
                      </div>
                      <SecondaryGlassButton
                        className="h-7 px-2.5 text-[12px]"
                        onClick={() => {
                          setManifestText(JSON.stringify(item, null, 2));
                          setManifestMode("editor");
                        }}
                        size="sm"
                      >
                        Load JSON
                      </SecondaryGlassButton>
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  <div className="flex flex-col gap-1.5">
                    <label
                      className="font-medium text-[12.5px] text-foreground"
                      htmlFor="bg-manifest-json"
                    >
                      1-file connector manifest (
                      <code className="font-mono">agent.json</code>)
                    </label>
                    <Textarea
                      className="min-h-[190px] font-mono text-[11.5px] leading-[1.5]"
                      id="bg-manifest-json"
                      onChange={(e) => setManifestText(e.target.value)}
                      spellCheck={false}
                      value={manifestText}
                    />
                  </div>

                  {manifestValidation.ok ? (
                    <div
                      className="flex flex-col gap-1.5 rounded-[12px] border border-success/25 bg-[color-mix(in_oklab,var(--success)_12%,transparent)] px-3 py-2.5 text-[12px] text-[color-mix(in_oklab,var(--success)_74%,var(--foreground))] dark:text-success"
                      data-slot="manifest-validation-ok"
                      role="status"
                    >
                      <div>
                        <strong>Valid &amp; secure manifest:</strong>{" "}
                        {manifestValidation.name} (
                        <code className="font-mono">
                          {manifestValidation.id}
                        </code>
                        ) ·{" "}
                        <code className="font-mono">
                          {manifestValidation.driver}
                        </code>{" "}
                        · {manifestValidation.capabilityCount} capabilities
                      </div>
                      <div className="flex flex-col gap-0.5 text-[11.5px]">
                        <span className="inline-flex items-center gap-1.5">
                          <IconCheck className="size-3.5" stroke={2.3} />
                          Valid JSON &amp; schemaVersion 1 (ACP Registry
                          superset)
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <IconShieldCheck className="size-3.5" stroke={2} />
                          SSRF / cloud-metadata check passed · envAllowlist
                          contains 0 server secrets
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div
                      className="flex items-start gap-2 rounded-[12px] border border-destructive/30 bg-[color-mix(in_oklab,var(--destructive)_12%,transparent)] px-3 py-2.5 text-[12px] text-destructive"
                      data-slot="manifest-validation-error"
                      role="alert"
                    >
                      <IconAlertTriangle
                        className="mt-0.5 size-4 shrink-0"
                        stroke={2}
                      />
                      <span>
                        <strong>Blocked by validator:</strong>{" "}
                        {manifestValidation.error}
                      </span>
                    </div>
                  )}
                </>
              )}
            </>
          ) : null}

          {submitError ? (
            <div
              className="flex items-start gap-2 rounded-[12px] border border-destructive/30 bg-[color-mix(in_oklab,var(--destructive)_12%,transparent)] px-3 py-2.5 text-[12px] text-destructive"
              role="alert"
            >
              <IconAlertTriangle
                className="mt-0.5 size-4 shrink-0"
                stroke={2}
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
              <SecondaryGlassButton
                disabled={rescanning || submitting}
                icon={
                  <IconRefresh
                    className={cn(
                      "size-3.5",
                      rescanning && "animate-spin motion-reduce:animate-none",
                    )}
                  />
                }
                onClick={onRescanLocal}
                size="sm"
              >
                {rescanning ? "Scanning…" : "Re-scan"}
              </SecondaryGlassButton>
            ) : tab === "remote" ? (
              <SecondaryGlassButton
                disabled={probing || submitting}
                onClick={() => void handleTestRemote()}
                size="sm"
              >
                {probing ? "Testing…" : "Test connection"}
              </SecondaryGlassButton>
            ) : null}

            <PrimaryButton
              disabled={
                submitting ||
                (tab === "local" && !pickedBinary) ||
                (tab === "manifest" && !manifestValidation.ok)
              }
              onClick={() => void handlePrimarySubmit()}
              size="sm"
            >
              {submitting
                ? "Connecting…"
                : tab === "local"
                  ? "Verify & Connect"
                  : tab === "remote"
                    ? "Connect"
                    : "Import & Connect"}
            </PrimaryButton>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
