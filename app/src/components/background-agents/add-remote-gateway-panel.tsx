import {
  IconChevronDown,
  IconCopy,
  IconExternalLink,
} from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { InfoTip, SegmentedTabs } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import {
  type BackgroundAgentManifest,
  slugifyAgentName,
} from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import { AgentMarkPlate, BgStatusPill } from "./bg-parts";

export type RemotePreset = "hermes" | "openclaw" | "a2a";

export interface AddRemoteGatewayPanelProps {
  remotePreset: RemotePreset;
  templateManifest: BackgroundAgentManifest | null;
  hermesUrl: string;
  hermesProfile: string;
  hermesKey: string;
  hermesProfileError: string | null;
  openclawMode: "ws" | "http";
  openclawUrl: string;
  openclawAgentId: string;
  openclawToken: string;
  a2aUrl: string;
  a2aToken: string;
  a2aDiscovered: boolean;
  probing: boolean;
  remoteTestResult: {
    tone: "success" | "warning" | "error";
    text: string;
  } | null;
  onPresetChange: (preset: RemotePreset) => void;
  onHermesUrlChange: (value: string) => void;
  onHermesProfileChange: (value: string) => void;
  onHermesKeyChange: (value: string) => void;
  onOpenclawModeChange: (mode: "ws" | "http") => void;
  onOpenclawUrlChange: (value: string) => void;
  onOpenclawAgentIdChange: (value: string) => void;
  onOpenclawTokenChange: (value: string) => void;
  onA2aUrlChange: (value: string) => void;
  onA2aTokenChange: (value: string) => void;
  onDiscoverA2a: () => void;
}

function copySnippet(text: string, label: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => {});
  }
  toast.add({ title: `Copied ${label}`, type: "info" });
}

const REMOTE_PRESETS = [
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
] as const;

export function AddRemoteGatewayPanel({
  remotePreset,
  templateManifest,
  hermesUrl,
  hermesProfile,
  hermesKey,
  hermesProfileError,
  openclawMode,
  openclawUrl,
  openclawAgentId,
  openclawToken,
  a2aUrl,
  a2aToken,
  a2aDiscovered,
  probing,
  remoteTestResult,
  onPresetChange,
  onHermesUrlChange,
  onHermesProfileChange,
  onHermesKeyChange,
  onOpenclawModeChange,
  onOpenclawUrlChange,
  onOpenclawAgentIdChange,
  onOpenclawTokenChange,
  onA2aUrlChange,
  onA2aTokenChange,
  onDiscoverA2a,
}: AddRemoteGatewayPanelProps) {
  const [setupOpen, setSetupOpen] = useState(false);

  const callbackBaseUrl =
    typeof window !== "undefined" &&
    window.location?.origin &&
    window.location.origin !== "null"
      ? window.location.origin
      : "https://supabots.example.com";

  const effectiveHermesPrefix = useMemo(() => {
    const clean =
      hermesUrl.trim().replace(/\/$/, "") || "https://hermes.example.com:8642";
    const profile = hermesProfile.trim();
    if (profile) return `${clean}/p/${profile}`;
    return hermesUrl.trim() ? clean : `${clean}/p/ops`;
  }, [hermesUrl, hermesProfile]);

  const hermesYamlSnippet = useMemo(() => {
    const p = hermesProfile.trim() || "default";
    const slug = slugifyAgentName(`hermes-${p}`);
    return `# ~/.hermes/profiles/${p}/config.yaml
mcp_servers:
  supabots:
    url: "${callbackBaseUrl}/api/background-agents/mcp/connections/bga_${slug}"
    headers:
      Authorization: "Bearer <generated_on_connect>"
    identity_header:
      name: "X-Hermes-Profile"
      value_from: "profile"`;
  }, [callbackBaseUrl, hermesProfile]);

  const openclawMcpSnippet = useMemo(
    () => `openclaw mcp set supabots '{
  "url": "${callbackBaseUrl}/api/background-agents/mcp/connections/bga_openclaw",
  "transport": "streamable-http",
  "headers": { "Authorization": "Bearer <generated_on_connect>" },
  "connectionTimeoutMs": 5000,
  "requestTimeoutMs": 20000
}'`,
    [callbackBaseUrl],
  );

  const templateLoginHint =
    templateManifest?.local?.detect.authCheck?.loginHint;
  const templateDocsUrl =
    templateManifest?.remote?.auth.docsUrl ??
    templateManifest?.local?.detect.installHints?.docsUrl;

  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        {REMOTE_PRESETS.map((preset) => {
          const active = remotePreset === preset.id;
          return (
            <button
              aria-pressed={active}
              className={cn(
                "flex cursor-pointer flex-col items-start gap-1.5 rounded-[10px] border p-2.5 text-left outline-none transition-colors duration-fast focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
                active
                  ? "border-primary/50 bg-[color-mix(in_oklab,var(--primary)_9%,var(--card))]"
                  : "border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] hover:bg-surface-hover",
              )}
              key={preset.id}
              onClick={() => onPresetChange(preset.id)}
              type="button"
            >
              <AgentMarkPlate mark={preset.mark} name={preset.name} size="sm" />
              <div className="w-full min-w-0">
                <div className="truncate font-semibold text-[12px] text-foreground">
                  {preset.name}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground leading-[1.35]">
                  {preset.sub}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {templateManifest && (templateLoginHint || templateDocsUrl) ? (
        <div className="rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] px-3 py-2">
          <button
            aria-expanded={setupOpen}
            className="flex w-full cursor-pointer items-center justify-between text-left font-medium text-[12px] text-foreground outline-none"
            onClick={() => setSetupOpen((was) => !was)}
            type="button"
          >
            <span>Quick setup · {templateManifest.name}</span>
            <IconChevronDown
              aria-hidden
              className={cn(
                "size-3.5 text-muted-foreground transition-transform duration-fast",
                setupOpen && "rotate-180",
              )}
              stroke={1.75}
            />
          </button>
          {setupOpen ? (
            <div className="mt-2 flex flex-col gap-1.5 border-hairline border-t pt-2 text-[12px] text-muted-foreground">
              {templateLoginHint ? <p>{templateLoginHint}</p> : null}
              {templateDocsUrl ? (
                <a
                  className="inline-flex w-fit items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
                  href={templateDocsUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  Gateway documentation
                  <IconExternalLink
                    aria-hidden
                    className="size-3"
                    stroke={1.75}
                  />
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {remotePreset === "hermes" ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label
              className="font-medium text-[12px] text-foreground"
              htmlFor="bg-hermes-url"
            >
              Gateway URL
            </label>
            <Input
              className="h-8 font-mono text-[12px]"
              id="bg-hermes-url"
              onChange={(e) => onHermesUrlChange(e.target.value)}
              placeholder="https://hermes.example.com:8642"
              value={hermesUrl}
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1.3fr]">
            <div className="flex flex-col gap-1">
              <label
                className="flex items-center justify-between font-medium text-[12px] text-foreground"
                htmlFor="bg-hermes-profile"
              >
                <span>Profile</span>
                <span className="font-normal text-[11px] text-muted-foreground">
                  Optional
                </span>
              </label>
              <Input
                className="h-8 font-mono text-[12px]"
                id="bg-hermes-profile"
                onChange={(e) => onHermesProfileChange(e.target.value)}
                placeholder="ops"
                value={hermesProfile}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                className="font-medium text-[12px] text-foreground"
                htmlFor="bg-hermes-key"
              >
                API_SERVER_KEY
              </label>
              <Input
                className="h-8 font-mono text-[12px]"
                id="bg-hermes-key"
                onChange={(e) => onHermesKeyChange(e.target.value)}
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
            <p className="text-[11px] text-muted-foreground">
              Route:{" "}
              <code className="font-mono text-foreground">
                {effectiveHermesPrefix}/v1/runs
              </code>
            </p>
          )}

          <div className="rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="font-medium text-[11px] text-muted-foreground">
                Supabots MCP Callback YAML
              </span>
              <Button
                onClick={() => copySnippet(hermesYamlSnippet, "Hermes YAML")}
                size="xs"
                type="button"
                variant="secondary"
              >
                <IconCopy className="size-3" stroke={1.75} />
                Copy YAML
              </Button>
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
            <span className="font-medium text-[12px] text-foreground">
              Transport
            </span>
            <SegmentedTabs
              aria-label="OpenClaw transport mode"
              onValueChange={onOpenclawModeChange}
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
              className="font-medium text-[12px] text-foreground"
              htmlFor="bg-openclaw-url"
            >
              Gateway endpoint
            </label>
            <Input
              className="h-8 font-mono text-[12px]"
              id="bg-openclaw-url"
              onChange={(e) => onOpenclawUrlChange(e.target.value)}
              placeholder={
                openclawMode === "ws"
                  ? "wss://openclaw.example.com:18789"
                  : "https://openclaw.example.com:18789/v1/responses"
              }
              value={openclawUrl}
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1.4fr]">
            <div className="flex flex-col gap-1">
              <label
                className="font-medium text-[12px] text-foreground"
                htmlFor="bg-openclaw-agent"
              >
                Agent ID
              </label>
              <Input
                className="h-8 font-mono text-[12px]"
                id="bg-openclaw-agent"
                onChange={(e) => onOpenclawAgentIdChange(e.target.value)}
                placeholder="main"
                value={openclawAgentId}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label
                className="font-medium text-[12px] text-foreground"
                htmlFor="bg-openclaw-token"
              >
                Gateway token
              </label>
              <Input
                className="h-8 font-mono text-[12px]"
                id="bg-openclaw-token"
                onChange={(e) => onOpenclawTokenChange(e.target.value)}
                placeholder="Paste OpenClaw gateway token"
                type="password"
                value={openclawToken}
              />
            </div>
          </div>

          {openclawMode === "ws" ? (
            <div className="flex items-start justify-between gap-2.5 rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3 text-[12px]">
              <div className="min-w-0 flex-1">
                <div className="font-semibold text-foreground">
                  V3 Ed25519 Device Pairing
                </div>
                <p className="mt-0.5 text-muted-foreground">
                  Approve once on first connect:
                </p>
                <code className="mt-1 block font-mono text-[11px] text-foreground">
                  openclaw devices list &amp;&amp; openclaw devices approve
                  &lt;requestId&gt;
                </code>
              </div>
              <Button
                onClick={() =>
                  copySnippet(
                    "openclaw devices list && openclaw devices approve ",
                    "pairing command",
                  )
                }
                size="xs"
                type="button"
                variant="secondary"
              >
                Copy
              </Button>
            </div>
          ) : (
            <div className="rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3 text-[12px] text-muted-foreground">
              Zero-pairing SSE mode using{" "}
              <code className="font-mono text-foreground">
                x-openclaw-session-key: supabots:&lt;bot&gt;:&lt;thread&gt;
              </code>{" "}
              and Bearer auth.
            </div>
          )}

          <div className="rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="font-medium text-[11px] text-muted-foreground">
                OpenClaw Streamable HTTP MCP callback setup
              </span>
              <Button
                onClick={() =>
                  copySnippet(openclawMcpSnippet, "OpenClaw MCP snippet")
                }
                size="xs"
                type="button"
                variant="secondary"
              >
                <IconCopy className="size-3" stroke={1.75} />
                Copy cmd
              </Button>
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
            <div className="flex items-center gap-1.5">
              <label
                className="font-medium text-[12px] text-foreground"
                htmlFor="bg-a2a-url"
              >
                A2A server base URL
              </label>
              <InfoTip label="About A2A discovery">
                Fetches{" "}
                <code className="font-mono">/.well-known/agent-card.json</code>{" "}
                with <code className="font-mono">A2A-Version: 1.0</code> (v0.3
                fallback).
              </InfoTip>
            </div>
            <div className="flex items-center gap-2">
              <Input
                className="h-8 flex-1 font-mono text-[12px]"
                id="bg-a2a-url"
                onChange={(e) => onA2aUrlChange(e.target.value)}
                placeholder="https://agent.example.com"
                value={a2aUrl}
              />
              <Button
                disabled={probing}
                onClick={onDiscoverA2a}
                size="sm"
                type="button"
                variant="secondary"
              >
                Discover card
              </Button>
            </div>
          </div>

          {a2aDiscovered ? (
            <div className="flex flex-col gap-1.5 rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3 text-[12px]">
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
              className="flex items-center justify-between font-medium text-[12px] text-foreground"
              htmlFor="bg-a2a-token"
            >
              <span>Bearer token</span>
              <span className="font-normal text-[11px] text-muted-foreground">
                Encrypted in Vault
              </span>
            </label>
            <Input
              className="h-8 font-mono text-[12px]"
              id="bg-a2a-token"
              onChange={(e) => onA2aTokenChange(e.target.value)}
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
            "flex items-start gap-2 rounded-[10px] border px-3 py-2.5 text-[12px] leading-[1.45]",
            remoteTestResult.tone === "success" &&
              "border-success/25 bg-[color-mix(in_oklab,var(--success)_11%,var(--card))] text-[color-mix(in_oklab,var(--success)_74%,var(--foreground))] dark:text-success",
            remoteTestResult.tone === "warning" &&
              "border-warning/30 bg-[color-mix(in_oklab,var(--warning)_12%,var(--card))] text-[color-mix(in_oklab,var(--warning)_66%,var(--foreground))] dark:text-warning",
            remoteTestResult.tone === "error" &&
              "border-destructive/30 bg-[color-mix(in_oklab,var(--destructive)_11%,var(--card))] text-destructive",
          )}
          role={remoteTestResult.tone === "error" ? "alert" : "status"}
        >
          <span>{remoteTestResult.text}</span>
        </div>
      ) : null}
    </>
  );
}
