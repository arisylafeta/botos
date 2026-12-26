import {
  IconChevronDown,
  IconCopy,
  IconExternalLink,
  IconShieldCheck,
} from "@tabler/icons-react";
import { useState } from "react";
import { GlassSwitch, InfoTip } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  BackgroundAgentManifest,
  DetectedLocalAgent,
} from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import {
  AgentMarkPlate,
  BgStatusPill,
  copyToClipboard,
  inferMarkForAgent,
} from "./bg-parts";
import { BotGrantsPicker } from "./bot-grants-picker";
import type { GrantableBot } from "./bot-grants-popover";

export interface AddLocalCliPanelProps {
  detected: readonly DetectedLocalAgent[];
  detectScope?: "local_host" | "desktop_only";
  pickedBinary: DetectedLocalAgent | null;
  templateManifest: BackgroundAgentManifest | null;
  workspace: string;
  worktreeEnabled: boolean;
  bots: readonly GrantableBot[];
  selectedBotIds: readonly string[];
  onSelectLocalId: (id: string) => void;
  onWorkspaceChange: (value: string) => void;
  onWorktreeChange: (checked: boolean) => void;
  onToggleBot: (botId: string) => void;
}

export function AddLocalCliPanel({
  detected,
  detectScope,
  pickedBinary,
  templateManifest,
  workspace,
  worktreeEnabled,
  bots,
  selectedBotIds,
  onSelectLocalId,
  onWorkspaceChange,
  onWorktreeChange,
  onToggleBot,
}: AddLocalCliPanelProps) {
  const [setupOpen, setSetupOpen] = useState(
    Boolean(templateManifest && !pickedBinary),
  );

  const installHints = templateManifest?.local?.detect.installHints;
  const loginHint = templateManifest?.local?.detect.authCheck?.loginHint;
  const installCommands = [
    installHints?.brew ? { label: "Homebrew", cmd: installHints.brew } : null,
    installHints?.npm ? { label: "npm", cmd: installHints.npm } : null,
    installHints?.uvx ? { label: "uvx", cmd: installHints.uvx } : null,
    installHints?.curl ? { label: "Shell", cmd: installHints.curl } : null,
  ].filter((item): item is { label: string; cmd: string } => item !== null);
  const hasQuickSetup =
    installCommands.length > 0 ||
    Boolean(loginHint) ||
    Boolean(installHints?.docsUrl);

  const activeName =
    pickedBinary?.name ?? templateManifest?.name ?? "this agent";

  return (
    <>
      {templateManifest ? (
        <div
          className="flex flex-col gap-2 rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3"
          data-slot="template-quick-setup"
        >
          <div className="flex items-center gap-2.5">
            <AgentMarkPlate
              mark={inferMarkForAgent({
                mark: templateManifest.mark,
                manifestId: templateManifest.id,
                driver: templateManifest.driver,
              })}
              name={templateManifest.name}
              size="sm"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold text-[13px] text-foreground">
                {templateManifest.name}
              </div>
              <p className="truncate text-[12px] text-muted-foreground">
                {templateManifest.description}
              </p>
            </div>
            {hasQuickSetup ? (
              <Button
                aria-expanded={setupOpen}
                onClick={() => setSetupOpen((was) => !was)}
                size="sm"
                type="button"
                variant="ghost"
              >
                Quick setup
                <IconChevronDown
                  aria-hidden
                  className={cn(
                    "size-3.5 transition-transform duration-fast",
                    setupOpen && "rotate-180",
                  )}
                  stroke={1.75}
                />
              </Button>
            ) : null}
          </div>

          {hasQuickSetup && setupOpen ? (
            <div className="flex flex-col gap-2 border-hairline border-t pt-2.5 text-[12px]">
              {installCommands.map((entry) => (
                <div
                  className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-background px-2.5 py-1.5"
                  key={entry.label}
                >
                  <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground">
                    {entry.cmd}
                  </code>
                  <Button
                    onClick={() =>
                      void copyToClipboard(
                        entry.cmd,
                        `${entry.label} install command`,
                      )
                    }
                    size="xs"
                    type="button"
                    variant="secondary"
                  >
                    <IconCopy className="size-3" stroke={1.75} />
                    Copy
                  </Button>
                </div>
              ))}
              {loginHint ? (
                <p className="text-[12px] text-muted-foreground leading-[1.45]">
                  <strong className="font-medium text-foreground">
                    Sign-in:
                  </strong>{" "}
                  {loginHint}
                </p>
              ) : null}
              {installHints?.docsUrl ? (
                <a
                  className="inline-flex w-fit items-center gap-1 font-medium text-[12px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  href={installHints.docsUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  Setup documentation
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

      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="font-semibold text-[12px] text-foreground">
            Detected on this machine
          </span>
          {detectScope === "desktop_only" ? null : (
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {detected.length} {detected.length === 1 ? "binary" : "binaries"}{" "}
              found
            </span>
          )}
        </div>

        {detectScope === "desktop_only" ? (
          <div className="rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3 text-[12px] text-muted-foreground">
            Local CLI scanning is off on hosted Team servers — connect via{" "}
            <strong className="text-foreground">Remote / Cloud</strong> or{" "}
            <strong className="text-foreground">Desktop Bridge</strong>.
          </div>
        ) : detected.length === 0 ? (
          <div className="rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] p-3 text-[12px] text-muted-foreground">
            {templateManifest ? (
              <>
                <strong className="text-foreground">
                  {templateManifest.name}
                </strong>{" "}
                was not detected locally yet. You can still connect using its
                template command or click{" "}
                <strong className="text-foreground">Re-scan</strong> after
                installing.
              </>
            ) : (
              <>
                No supported local CLIs detected yet. Click{" "}
                <strong className="text-foreground">Re-scan</strong> or switch
                to <strong className="text-foreground">Custom Manifest</strong>.
              </>
            )}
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
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-3 rounded-[10px] border px-3 py-2.5 text-left outline-none transition-colors duration-fast focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)",
                    pressed
                      ? "border-primary/50 bg-[color-mix(in_oklab,var(--primary)_9%,var(--card))]"
                      : "border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] hover:bg-surface-hover",
                  )}
                  key={bin.id}
                  onClick={() => onSelectLocalId(bin.id)}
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
          <div className="flex items-start justify-between gap-2.5 rounded-[10px] border border-warning/30 bg-[color-mix(in_oklab,var(--warning)_12%,var(--card))] px-3 py-2.5 text-[12px] text-[color-mix(in_oklab,var(--warning)_66%,var(--foreground))] dark:text-warning">
            <div className="min-w-0 flex-1 leading-[1.45]">
              <strong>{pickedBinary.name} needs sign-in first.</strong>{" "}
              {pickedBinary.authHint}
            </div>
            <Button
              onClick={() =>
                void copyToClipboard(
                  pickedBinary.loginCommand ?? `${pickedBinary.command} login`,
                  "login command",
                )
              }
              size="sm"
              type="button"
              variant="secondary"
            >
              <IconCopy className="size-3" stroke={1.75} />
              Copy cmd
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-[10px] border border-success/25 bg-[color-mix(in_oklab,var(--success)_11%,var(--card))] px-3 py-2 text-[12px] leading-[1.45] text-[color-mix(in_oklab,var(--success)_74%,var(--foreground))] dark:text-success">
            <IconShieldCheck className="size-4 shrink-0" stroke={1.75} />
            <span className="min-w-0 flex-1 truncate">
              <strong>Auth verified:</strong> {pickedBinary.authHint}
            </span>
            <InfoTip label="About auth and callbacks">
              Ephemeral Supabots callback MCP is injected automatically on{" "}
              <code className="font-mono">session/new</code>.
            </InfoTip>
          </div>
        )
      ) : null}

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <label
            className="font-medium text-[12px] text-foreground"
            htmlFor="bg-local-workspace"
          >
            Allowed workspace
          </label>
          <InfoTip label="About allowed workspace">
            Spawned CLI processes are confined to this path with a stripped
            environment allowlist.
          </InfoTip>
        </div>
        <Input
          className="font-mono text-base md:h-8 md:text-[12px]"
          id="bg-local-workspace"
          onChange={(e) => onWorkspaceChange(e.target.value)}
          placeholder="~/projects/my-repo"
          value={workspace}
        />
      </div>

      <div className="flex items-center justify-between gap-3 rounded-[10px] border border-hairline bg-[color-mix(in_oklab,var(--card)_96%,var(--foreground))] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-medium text-[12px] text-foreground">
            Isolated Git worktree per task
          </span>
          <InfoTip label="About Git worktrees">
            Prevents parallel background runs from colliding on uncommitted
            edits.
          </InfoTip>
        </div>
        <GlassSwitch
          aria-label="Isolated Git worktree per task"
          checked={worktreeEnabled}
          onCheckedChange={onWorktreeChange}
          size="sm"
        />
      </div>

      <BotGrantsPicker
        agentLabel={activeName}
        bots={bots}
        onToggleBot={onToggleBot}
        selectedBotIds={selectedBotIds}
      />
    </>
  );
}
