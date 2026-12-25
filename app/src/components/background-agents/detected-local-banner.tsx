import { IconCheck, IconCopy, IconRefresh } from "@tabler/icons-react";
import { useState } from "react";
import { CRISP_CARD_SURFACE } from "@/components/connections/liquid-parts";
import { SurfaceCard } from "@/components/layout/page-parts";
import { PrimaryButton, SecondaryGlassButton } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { DetectedLocalAgent } from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import { AgentMarkPlate, BgStatusPill } from "./bg-parts";

export interface DetectedLocalBannerProps {
  detected: readonly DetectedLocalAgent[];
  rescanning?: boolean;
  enablingIds?: ReadonlySet<string>;
  enablingAll?: boolean;
  onRescan: () => void;
  onEnableOne: (binary: DetectedLocalAgent) => void;
  onEnableAllReady: (binaries: DetectedLocalAgent[]) => void;
}

/**
 * Collapsible "Detected on this machine" auto-discovery card directly above Connected Workers.
 * Shows actionable unenabled CLIs by default with a 1-click toggle to inspect all detected binaries.
 */
export function DetectedLocalBanner({
  detected,
  rescanning = false,
  enablingIds,
  enablingAll = false,
  onRescan,
  onEnableOne,
  onEnableAllReady,
}: DetectedLocalBannerProps) {
  const [expanded, setExpanded] = useState(false);

  if (detected.length === 0) return null;

  const signedInCount = detected.filter((b) => b.authStatus === "ready").length;
  const readyUnenabled = detected.filter(
    (b) => b.authStatus === "ready" && !b.alreadyEnabled,
  );
  const actionable = detected.filter((b) => !b.alreadyEnabled);
  const visible = expanded ? detected : actionable;

  const copyLoginCommand = (binary: DetectedLocalAgent) => {
    const cmd = binary.loginCommand ?? `${binary.command} login`;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(cmd).catch(() => {});
    }
    toast.add({ title: `Copied \`${cmd}\``, type: "info" });
  };

  return (
    <SurfaceCard
      className={cn(CRISP_CARD_SURFACE, "mt-5 overflow-hidden p-0")}
      data-slot="detected-local-banner"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-3 sm:items-center">
        <div className="flex min-w-0 items-start gap-2.5 sm:items-center">
          <AgentMarkPlate mark="terminal" name="Local CLI" size="sm" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-[13.5px] tracking-[-0.01em] text-foreground">
                Detected on this machine
              </span>
              <BgStatusPill tone="success">
                {detected.length} {detected.length === 1 ? "CLI" : "CLIs"} found
                {" · "}
                {signedInCount} signed in
              </BgStatusPill>
            </div>
            <p className="mt-0.5 text-[11.5px] text-muted-foreground leading-[1.45]">
              Inherits local logins safely via ACP / native RPC — zero token
              extraction, isolated Git worktrees by default.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <SecondaryGlassButton
            className="h-7 px-3 text-[12px]"
            disabled={rescanning}
            icon={
              <IconRefresh
                className={cn(
                  "size-3.5",
                  rescanning && "animate-spin motion-reduce:animate-none",
                )}
                stroke={1.85}
              />
            }
            onClick={onRescan}
            size="sm"
          >
            {rescanning ? "Scanning…" : "Re-scan"}
          </SecondaryGlassButton>

          {readyUnenabled.length > 0 ? (
            <PrimaryButton
              className="h-7 px-3 text-[12px]"
              disabled={enablingAll}
              onClick={() => onEnableAllReady(readyUnenabled)}
              size="sm"
            >
              {enablingAll
                ? "Enabling…"
                : `Enable all ready (${readyUnenabled.length})`}
            </PrimaryButton>
          ) : null}

          <Button
            className="h-7 px-2.5 text-[12px] text-muted-foreground hover:text-foreground"
            onClick={() => setExpanded((was) => !was)}
            size="xs"
            type="button"
            variant="ghost"
          >
            {expanded
              ? actionable.length > 0
                ? "Show actionable"
                : "Collapse"
              : `Show all ${detected.length}`}
          </Button>
        </div>
      </div>

      {visible.length > 0 ? (
        <div className="border-hairline border-t">
          {visible.map((binary, idx) => {
            const cmdDisplay = [binary.command, ...binary.args]
              .filter(Boolean)
              .join(" ");
            const busy = enablingIds?.has(binary.id) ?? false;
            return (
              <div
                className={cn(
                  "flex flex-wrap items-center gap-2.5 px-4 py-2.5 sm:flex-nowrap",
                  idx > 0 && "border-hairline border-t",
                )}
                key={binary.id}
              >
                <AgentMarkPlate
                  mark={binary.mark ?? binary.manifestId}
                  name={binary.name}
                  size="xs"
                />
                <div className="min-w-[140px] flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-[13px] text-foreground">
                      {binary.name}
                    </span>
                    {binary.version ? (
                      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        {binary.version}
                      </span>
                    ) : null}
                  </div>
                  <p className="truncate text-[11.5px] text-muted-foreground">
                    {binary.authHint}
                  </p>
                </div>

                <span
                  className="max-w-full truncate rounded-full border border-hairline bg-secondary px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground sm:max-w-[230px]"
                  title={cmdDisplay}
                >
                  {cmdDisplay}
                </span>

                {binary.authStatus === "ready" ? (
                  binary.alreadyEnabled ? (
                    <SecondaryGlassButton
                      className="h-7 px-2.5 text-[12px]"
                      disabled
                      icon={<IconCheck className="size-3.5" stroke={2.2} />}
                      size="sm"
                    >
                      Enabled
                    </SecondaryGlassButton>
                  ) : (
                    <PrimaryButton
                      className="h-7 px-3 text-[12px]"
                      disabled={busy || enablingAll}
                      onClick={() => onEnableOne(binary)}
                      size="sm"
                    >
                      {busy ? "Enabling…" : "Enable"}
                    </PrimaryButton>
                  )
                ) : (
                  <SecondaryGlassButton
                    className="h-7 px-2.5 text-[12px]"
                    icon={<IconCopy className="size-3" stroke={1.9} />}
                    onClick={() => copyLoginCommand(binary)}
                    size="sm"
                  >
                    Sign in
                  </SecondaryGlassButton>
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </SurfaceCard>
  );
}
