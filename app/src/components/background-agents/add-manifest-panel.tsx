import { IconAlertTriangle, IconShieldCheck } from "@tabler/icons-react";
import { InfoTip, SegmentedTabs } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  type BackgroundAgentManifest,
  BUILTIN_BACKGROUND_AGENT_MANIFESTS,
  driverTransportLabel,
  type ManifestValidationResult,
  OFFICIAL_ACP_REGISTRY_PREFIX,
} from "@/lib/background-agents";
import { AgentMarkPlate, inferMarkForAgent, TransportChip } from "./bg-parts";

export const DEFAULT_STARTER_MANIFEST_JSON = JSON.stringify(
  {
    $schema: "https://supabots.dev/schemas/background-agent/v1.json",
    schemaVersion: 1,
    id: "goose-acp",
    name: "Goose (Block)",
    version: "1.4.0",
    description:
      "Extensible open-source local engineering agent over native ACP stdio.",
    maintainer: "community",
    category: "coding",
    locality: "local_host",
    driver: "acp_stdio",
    mark: null,
    supportedAuthModes: ["api_key", "none"],
    tosPolicy: { allowConsumerOAuthInTeam: false },
    local: {
      detect: { binaries: ["goose"], versionArgs: ["--version"] },
      spawn: {
        command: "$DETECTED",
        args: ["acp"],
        envAllowlist: ["PATH", "HOME", "LANG", "TERM"],
      },
      worktree: { supported: true, defaultEnabled: true },
    },
    configFields: [],
    capabilities: {
      streaming: true,
      nativeMidTurnSteer: true,
      sessionResume: true,
      sessionFork: false,
      gitWorktree: true,
      interactivePermissions: true,
      structuredDiffs: true,
      mcpInjection: true,
      httpPushHooks: false,
      pushWebhooks: false,
      costTelemetry: "none",
      resumableWatchCursor: false,
    },
  },
  null,
  2,
);

export interface AddManifestPanelProps {
  manifestMode: "editor" | "browse";
  manifestText: string;
  manifestValidation: ManifestValidationResult;
  registryManifests: readonly BackgroundAgentManifest[];
  onManifestModeChange: (mode: "editor" | "browse") => void;
  onManifestTextChange: (text: string) => void;
}

export function AddManifestPanel({
  manifestMode,
  manifestText,
  manifestValidation,
  registryManifests,
  onManifestModeChange,
  onManifestTextChange,
}: AddManifestPanelProps) {
  const catalogItems =
    registryManifests.length > 0
      ? registryManifests
      : BUILTIN_BACKGROUND_AGENT_MANIFESTS;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedTabs
          aria-label="Manifest source"
          onValueChange={onManifestModeChange}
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
          <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <span>Pick a manifest to load:</span>
            <InfoTip label="About ACP Registry">
              Compatible with{" "}
              <code className="font-mono">
                {OFFICIAL_ACP_REGISTRY_PREFIX}v1/latest/registry.json
              </code>
              .
            </InfoTip>
          </div>
          {catalogItems.map((item) => (
            <div
              className="flex items-center gap-3 rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3"
              key={item.id}
            >
              <AgentMarkPlate
                mark={inferMarkForAgent({
                  mark: item.mark,
                  manifestId: item.id,
                  driver: item.driver,
                })}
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
                <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
                  {item.description}
                </p>
              </div>
              <Button
                onClick={() => {
                  onManifestTextChange(JSON.stringify(item, null, 2));
                  onManifestModeChange("editor");
                }}
                size="sm"
                type="button"
                variant="secondary"
              >
                Load JSON
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <label
              className="font-medium text-[12px] text-foreground"
              htmlFor="bg-manifest-json"
            >
              1-file connector manifest (
              <code className="font-mono">agent.json</code>)
            </label>
            <Textarea
              className="min-h-[190px] font-mono text-[11.5px] leading-[1.5]"
              id="bg-manifest-json"
              onChange={(e) => onManifestTextChange(e.target.value)}
              spellCheck={false}
              value={manifestText}
            />
          </div>

          {manifestValidation.ok ? (
            <div
              className="flex items-center gap-2 rounded-[10px] border border-success/25 bg-[color-mix(in_oklab,var(--success)_11%,var(--card))] px-3 py-2 text-[12px] text-[color-mix(in_oklab,var(--success)_74%,var(--foreground))] dark:text-success"
              data-slot="manifest-validation-ok"
              role="status"
            >
              <IconShieldCheck className="size-4 shrink-0" stroke={1.75} />
              <span className="min-w-0 flex-1 truncate">
                <strong>Valid manifest:</strong> {manifestValidation.name} (
                <code className="font-mono">{manifestValidation.id}</code>) ·{" "}
                {manifestValidation.capabilityCount} capabilities
              </span>
              <InfoTip label="About manifest validation">
                Valid JSON &amp; schemaVersion 1 (driver:{" "}
                <code className="font-mono">{manifestValidation.driver}</code>).
                SSRF and envAllowlist secret checks passed.
              </InfoTip>
            </div>
          ) : (
            <div
              className="flex items-start gap-2 rounded-[10px] border border-destructive/30 bg-[color-mix(in_oklab,var(--destructive)_11%,var(--card))] px-3 py-2.5 text-[12px] text-destructive"
              data-slot="manifest-validation-error"
              role="alert"
            >
              <IconAlertTriangle
                className="mt-0.5 size-4 shrink-0"
                stroke={1.75}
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
  );
}
