import { IconCopy, IconKey, IconShieldCheck } from "@tabler/icons-react";
import { Fragment, useEffect, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { SurfaceCard } from "@/components/layout/page-parts";
import {
  GlassSwitch,
  InfoTip,
  PrimaryButton,
  SecondaryGlassButton,
} from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/toast";
import type {
  BackgroundAgent,
  UpdateBackgroundAgentInput,
} from "@/lib/background-agents";
import {
  AgentMarkPlate,
  agentDetailLine,
  agentStatusPresentation,
  BgStatusPill,
  inferMarkForAgent,
} from "./bg-parts";
import type { GrantableBot } from "./bot-grants-popover";

export interface ConfigureAgentSheetProps {
  agent: BackgroundAgent | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bots: readonly GrantableBot[];
  saving?: boolean;
  deleting?: boolean;
  rotatingToken?: boolean;
  rotatedToken?: string | null;
  busyGrantKey?: string | null;
  onSave: (id: string, input: UpdateBackgroundAgentInput) => Promise<void>;
  onDelete: (agent: BackgroundAgent) => Promise<void>;
  onRotateToken: (agent: BackgroundAgent) => void;
  onDismissRotatedToken?: () => void;
  onToggleBotGrant: (agentId: string, botId: string, granted: boolean) => void;
}

/**
 * Inset Sheet (`rounded-[22px]`) to configure a connected Background Agent, toggle per-Bot grants,
 * rotate its callback token, or disconnect it cleanly.
 */
export function ConfigureAgentSheet({
  agent,
  open,
  onOpenChange,
  bots,
  saving = false,
  deleting = false,
  rotatingToken = false,
  rotatedToken = null,
  busyGrantKey = null,
  onSave,
  onDelete,
  onRotateToken,
  onDismissRotatedToken,
  onToggleBotGrant,
}: ConfigureAgentSheetProps) {
  const [name, setName] = useState("");
  const [allowProactiveNotify, setAllowProactiveNotify] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!agent) return;
    setName(agent.name);
    setAllowProactiveNotify(agent.allowProactiveNotify);
    setEnabled(agent.enabled);
    setError(null);
  }, [agent]);

  if (!agent) {
    return (
      <Sheet onOpenChange={onOpenChange} open={false}>
        <SheetContent
          className="data-[side=right]:w-[min(calc(100vw-16px),480px)] data-[side=right]:sm:max-w-[480px]"
          side="right"
          variant="inset"
        />
      </Sheet>
    );
  }

  const status = agentStatusPresentation(agent);
  const grantedSet = new Set(agent.grantedBotIds ?? []);

  const handleSave = async () => {
    setError(null);
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Name cannot be empty.");
      return;
    }
    try {
      await onSave(agent.id, {
        name: trimmed,
        allowProactiveNotify,
        enabled,
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save changes.");
    }
  };

  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="gap-0 overflow-hidden rounded-[22px] p-0 data-[side=right]:w-[min(calc(100vw-16px),480px)] data-[side=right]:sm:max-w-[480px]"
        data-slot="configure-agent-sheet"
        side="right"
        variant="inset"
      >
        <SheetHeader className="shrink-0 border-hairline border-b px-5 py-4 pr-12">
          <SheetTitle className="font-semibold text-[18px] tracking-[-0.02em]">
            Configure agent
          </SheetTitle>
        </SheetHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          <div className="flex items-center gap-3">
            <AgentMarkPlate
              mark={inferMarkForAgent(agent)}
              name={agent.name}
              size="md"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <strong className="text-[14px] text-foreground">
                  {agent.name}
                </strong>
                <BgStatusPill dot pulse={status.pulse} tone={status.tone}>
                  {status.label}
                </BgStatusPill>
              </div>
              <p className="mt-0.5 truncate font-mono text-[11.5px] text-muted-foreground">
                {agentDetailLine(agent)}
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              className="font-medium text-[12.5px] text-foreground"
              htmlFor="bg-config-name"
            >
              Display name
            </label>
            <Input
              className="h-9 text-[13px]"
              id="bg-config-name"
              onChange={(e) => setName(e.target.value)}
              value={name}
            />
          </div>

          <SurfaceCard className="overflow-hidden border border-border bg-card/[0.97] bg-none p-0 shadow-xs backdrop-blur-none">
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-[13px] text-foreground">
                  Enabled for delegation
                </span>
                <InfoTip label="About delegation">
                  Pause to stop new dispatches without revoking credentials.
                </InfoTip>
              </div>
              <GlassSwitch
                aria-label="Enabled for delegation"
                checked={enabled}
                onCheckedChange={setEnabled}
                size="sm"
              />
            </div>
            <Separator className="mx-3.5 w-auto" />
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-[13px] text-foreground">
                  Allow proactive <code className="font-mono">notify_bot</code>
                </span>
                <InfoTip label="About proactive notifications">
                  Lets this worker ping its bound Bot asynchronously, protected
                  by loop and rate limits.
                </InfoTip>
              </div>
              <GlassSwitch
                aria-label="Allow proactive notify_bot"
                checked={allowProactiveNotify}
                onCheckedChange={setAllowProactiveNotify}
                size="sm"
              />
            </div>
          </SurfaceCard>

          <div className="flex flex-col gap-1.5">
            <span className="font-medium text-[12.5px] text-foreground">
              Granted Bots
            </span>
            <SurfaceCard className="overflow-hidden border border-border bg-card/[0.97] bg-none p-0 shadow-xs backdrop-blur-none">
              {bots.length === 0 ? (
                <p className="px-3.5 py-3 text-[12.5px] text-muted-foreground">
                  No Bots available yet.
                </p>
              ) : (
                bots.map((bot, idx) => {
                  const checked = grantedSet.has(bot.id);
                  const busy = busyGrantKey === `${agent.id}:${bot.id}`;
                  return (
                    <Fragment key={bot.id}>
                      {idx > 0 ? <Separator className="mx-3.5 w-auto" /> : null}
                      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-[13px]">
                        <span className="flex min-w-0 items-center gap-2.5">
                          <AbstractAvatar
                            avatarDesign={bot.avatarDesign}
                            botId={bot.id}
                            name={bot.name}
                            seed={bot.avatarSeed}
                            size={22}
                          />
                          <span className="truncate font-medium text-foreground">
                            {bot.name}
                          </span>
                        </span>
                        <GlassSwitch
                          aria-label={`Allow ${bot.name}`}
                          checked={checked}
                          disabled={busy}
                          onCheckedChange={(next) =>
                            onToggleBotGrant(agent.id, bot.id, next)
                          }
                          size="sm"
                        />
                      </div>
                    </Fragment>
                  );
                })
              )}
            </SurfaceCard>
          </div>

          <div className="liquid-inset flex flex-col gap-2 rounded-[12px] p-3 text-[12px] leading-[1.5] text-muted-foreground">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <IconShieldCheck
                  className="size-4 shrink-0 text-foreground"
                  stroke={1.8}
                />
                <strong className="text-foreground">Callback security</strong>
                <InfoTip label="About callback security">
                  Inbound callbacks require a verified run assertion and are
                  framed as untrusted worker output before waking the Bot.
                </InfoTip>
              </div>
              <SecondaryGlassButton
                className="h-7 px-3 text-[11.5px]"
                disabled={rotatingToken}
                icon={<IconKey className="size-3.5" />}
                onClick={() => onRotateToken(agent)}
                size="sm"
              >
                {rotatingToken ? "Rotating…" : "Rotate callback token"}
              </SecondaryGlassButton>
            </div>
            {rotatedToken ? (
              <div
                className="flex flex-col gap-1.5 rounded-[10px] border border-success/30 bg-[color-mix(in_oklab,var(--success)_10%,transparent)] p-2.5"
                data-slot="rotated-token-box"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[11.5px] text-foreground">
                    New one-time callback token
                  </span>
                  <div className="flex items-center gap-1">
                    <SecondaryGlassButton
                      className="h-6 px-2 text-[11px]"
                      icon={<IconCopy className="size-3" />}
                      onClick={() => {
                        if (
                          typeof navigator !== "undefined" &&
                          navigator.clipboard?.writeText
                        ) {
                          void navigator.clipboard
                            .writeText(rotatedToken)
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
                    >
                      Copy
                    </SecondaryGlassButton>
                    {onDismissRotatedToken ? (
                      <Button
                        className="h-6 px-2 text-[11px] text-muted-foreground"
                        onClick={onDismissRotatedToken}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        Dismiss
                      </Button>
                    ) : null}
                  </div>
                </div>
                <code className="block break-all rounded-[7px] border border-hairline bg-background px-2 py-1.5 font-mono text-[11px] text-foreground select-all">
                  {rotatedToken}
                </code>
              </div>
            ) : null}
          </div>

          {error ? (
            <p className="text-[12px] text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-hairline border-t bg-popover px-5 py-3 max-md:pb-[var(--safe-bottom-snug)]">
          <Button
            disabled={deleting || saving}
            onClick={() => void onDelete(agent)}
            size="sm"
            type="button"
            variant="destructive"
          >
            {deleting ? "Disconnecting…" : "Disconnect"}
          </Button>
          <PrimaryButton
            disabled={saving || deleting}
            onClick={() => void handleSave()}
            size="sm"
          >
            {saving ? "Saving…" : "Save changes"}
          </PrimaryButton>
        </div>
      </SheetContent>
    </Sheet>
  );
}
