import {
  IconCode,
  IconCpu,
  IconPlugConnected,
  IconServer,
  IconTerminal2,
} from "@tabler/icons-react";
import type * as React from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { Pill, type PillTone } from "@/components/liquid/pill";
import { toast } from "@/components/ui/toast";
import {
  type BackgroundAgent,
  type BackgroundAgentDriverId,
  mcpCallbackUrl,
} from "@/lib/background-agents";
import { markFor } from "@/lib/marks";
import { cn } from "@/lib/utils";

export type BgTone = Exclude<PillTone, "solid">;

const DOT_TONES: Record<BgTone, string> = {
  neutral: "bg-muted-foreground/65",
  accent: "bg-ring",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
};

export function BgStatusDot({
  tone = "neutral",
  pulse = false,
  className,
}: {
  tone?: BgTone;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        DOT_TONES[tone],
        pulse && "animate-pulse motion-reduce:animate-none",
        className,
      )}
    />
  );
}

/**
 * Semantic status pill consolidated onto canonical `Pill` (Surface B oklab tokens).
 */
export function BgStatusPill({
  tone = "neutral",
  dot = false,
  pulse = false,
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLSpanElement> & {
  tone?: BgTone;
  dot?: boolean;
  pulse?: boolean;
}) {
  return (
    <Pill
      className={cn("whitespace-nowrap px-2 text-[11px]", className)}
      data-slot="bg-status-pill"
      dot={dot}
      pulse={pulse}
      tone={tone}
      {...rest}
    >
      {children}
    </Pill>
  );
}

/**
 * Transport / branch micro-chip consolidated onto canonical `Pill`.
 */
export function TransportChip({
  children,
  mono = false,
  className,
}: {
  children: React.ReactNode;
  mono?: boolean;
  className?: string;
}) {
  return (
    <Pill
      className={cn(
        "whitespace-nowrap border-hairline bg-[color-mix(in_oklab,var(--foreground)_5%,var(--card))] px-2 text-[11px] text-muted-foreground",
        mono && "font-mono",
        className,
      )}
      tone="neutral"
    >
      {children}
    </Pill>
  );
}

const PLATE_SIZES = {
  xs: { box: "size-6 rounded-[6px]", icon: "size-3", mark: "size-3.5" },
  sm: { box: "size-7 rounded-[8px]", icon: "size-3.5", mark: "size-4" },
  md: { box: "size-9 rounded-[10px]", icon: "size-4", mark: "size-5" },
} as const;

function fallbackMarkIcon(mark: string | null | undefined, className: string) {
  switch (mark) {
    case "server":
      return <IconServer aria-hidden className={className} stroke={1.75} />;
    case "cpu":
      return <IconCpu aria-hidden className={className} stroke={1.75} />;
    case "code":
      return <IconCode aria-hidden className={className} stroke={1.75} />;
    case "plug":
      return (
        <IconPlugConnected aria-hidden className={className} stroke={1.75} />
      );
    default:
      return <IconTerminal2 aria-hidden className={className} stroke={1.75} />;
  }
}

export function inferMarkForAgent(agent: {
  mark?: string | null;
  manifestId?: string | null;
  driver?: BackgroundAgentDriverId;
  slug?: string;
}): string {
  if (agent.mark) return agent.mark;
  const key = (agent.manifestId ?? agent.slug ?? "").toLowerCase();
  if (key.includes("claude")) return "claude";
  if (key.includes("antigravity") || key === "agy") return "antigravity";
  if (key.includes("codex") || key.includes("openai")) return "openai";
  if (key.includes("gemini") || key.includes("google")) return "google";
  if (key.includes("hermes") || agent.driver === "hermes_gateway") {
    return "server";
  }
  if (key.includes("openclaw") || agent.driver === "openclaw_gateway") {
    return "cpu";
  }
  if (key.includes("opencode")) return "code";
  if (agent.driver === "a2a_http" || agent.driver === "http_async") {
    return "plug";
  }
  return "terminal";
}

/**
 * Brand/transport mark inside an opaque Surface B `in_oklab` squircle well (no hardcoded bg-white).
 */
export function AgentMarkPlate({
  mark,
  name,
  size = "md",
  className,
}: {
  mark: string | null | undefined;
  name: string;
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const spec = PLATE_SIZES[size];
  const hasBrandMark = Boolean(mark && markFor(mark));

  if (hasBrandMark) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "grid shrink-0 place-items-center border border-hairline bg-[color-mix(in_oklab,var(--card)_94%,var(--foreground))] text-foreground",
          spec.box,
          className,
        )}
      >
        <HarnessMark
          className={cn("rounded-none dark:bg-transparent dark:p-0", spec.mark)}
          id={mark ?? null}
          name={name}
        />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center border border-hairline bg-[color-mix(in_oklab,var(--card)_94%,var(--foreground))] text-muted-foreground",
        spec.box,
        className,
      )}
    >
      {fallbackMarkIcon(mark, spec.icon)}
    </span>
  );
}

export function formatCostUsd(costUsdMicros: number): string {
  const dollars = Math.max(0, costUsdMicros) / 1_000_000;
  if (dollars === 0) return "$0.00";
  if (dollars < 0.01) return "<$0.01";
  return `$${dollars.toFixed(2)}`;
}

export function formatElapsedCompact(
  startedAt: string,
  endAt?: string | null,
  nowMs = Date.now(),
): string {
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return "0m 00s";
  const end = endAt ? Date.parse(endAt) : nowMs;
  const totalSec = Math.max(
    0,
    Math.floor(((Number.isNaN(end) ? nowMs : end) - start) / 1000),
  );
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, "0")}m`;
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

export function agentStatusPresentation(agent: BackgroundAgent): {
  label: string;
  tone: BgTone;
  pulse: boolean;
} {
  if (!agent.enabled || agent.status === "paused") {
    return { label: "Paused", tone: "neutral", pulse: false };
  }
  const activeRuns = agent.activeRuns ?? 0;
  if (agent.status === "busy" || activeRuns > 0) {
    return {
      label: activeRuns > 0 ? `Running (${activeRuns})` : "Running",
      tone: "accent",
      pulse: true,
    };
  }
  if (agent.status === "online") {
    return { label: "Ready", tone: "success", pulse: false };
  }
  if (agent.status === "needs_auth") {
    return { label: "Needs sign-in", tone: "warning", pulse: false };
  }
  if (agent.status === "pending_pairing") {
    return { label: "Pending pairing", tone: "warning", pulse: true };
  }
  if (agent.status === "error") {
    return { label: "Error", tone: "danger", pulse: false };
  }
  return { label: "Offline", tone: "neutral", pulse: false };
}

export function agentDetailLine(agent: BackgroundAgent): string {
  if (agent.executionLocality === "remote_http") {
    const profile = agent.remoteConfig?.profile
      ? `/p/${agent.remoteConfig.profile}`
      : "";
    const endpoint = agent.endpointUrl
      ? `${agent.endpointUrl.replace(/\/$/, "")}${profile}`
      : "Remote gateway";
    return agent.description ? `${endpoint} · ${agent.description}` : endpoint;
  }
  const cmd = agent.commandConfig?.command ?? agent.slug;
  const args = agent.commandConfig?.args?.join(" ") ?? "";
  const fullCmd = args ? `${cmd} ${args}` : cmd;
  const workspace = agent.commandConfig?.defaultWorkspace;
  const worktree = agent.commandConfig?.worktreeEnabled ? "worktree" : null;
  return [fullCmd, workspace, worktree].filter(Boolean).join(" · ");
}

export { mcpCallbackUrl };

/**
 * Copies text to the clipboard and only shows a confirmation toast once the write resolves.
 */
export async function copyToClipboard(
  text: string,
  label: string,
): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    toast.add({
      title: `Couldn't copy ${label}`,
      description: "Clipboard access is unavailable in this browser.",
      type: "error",
    });
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast.add({ title: `Copied ${label}`, type: "info" });
    return true;
  } catch {
    toast.add({
      title: `Couldn't copy ${label}`,
      description: "Copy it manually from the box.",
      type: "error",
    });
    return false;
  }
}
