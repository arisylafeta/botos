import {
  IconCode,
  IconCpu,
  IconPlugConnected,
  IconServer,
  IconTerminal2,
} from "@tabler/icons-react";
import type * as React from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import type {
  BackgroundAgent,
  BackgroundAgentDriverId,
} from "@/lib/background-agents";
import { markFor } from "@/lib/marks";
import { cn } from "@/lib/utils";

export type BgTone = "neutral" | "accent" | "success" | "warning" | "danger";

/**
 * Semantic status pill styling strictly using `oklab` / sRGB tokens (ZERO `oklch` transparent
 * color-mix casts that cause pink tint in Blink).
 */
const PILL_TONES: Record<BgTone, string> = {
  neutral:
    "bg-[color-mix(in_oklab,var(--foreground)_7%,transparent)] text-muted-foreground",
  accent:
    "bg-[color-mix(in_oklab,var(--ring)_14%,transparent)] text-[color-mix(in_oklab,var(--ring)_76%,var(--foreground))] dark:bg-[color-mix(in_oklab,var(--ring)_18%,transparent)] dark:text-[color-mix(in_oklab,var(--ring)_78%,white)]",
  success:
    "bg-[color-mix(in_oklab,var(--success)_13%,transparent)] text-[color-mix(in_oklab,var(--success)_74%,var(--foreground))] dark:text-success",
  warning:
    "bg-[color-mix(in_oklab,var(--warning)_14%,transparent)] text-[color-mix(in_oklab,var(--warning)_66%,var(--foreground))] dark:text-warning",
  danger:
    "bg-[color-mix(in_oklab,var(--destructive)_12%,transparent)] text-destructive",
};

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
    <span
      className={cn(
        "inline-flex h-[22px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 font-medium text-[11px] tabular-nums leading-none",
        PILL_TONES[tone],
        className,
      )}
      data-slot="bg-status-pill"
      data-tone={tone}
      {...rest}
    >
      {dot ? <BgStatusDot pulse={pulse} tone={tone} /> : null}
      {children}
    </span>
  );
}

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
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-full border border-hairline bg-inset px-2 font-medium text-[11px] text-muted-foreground",
        mono && "font-mono text-[10.5px]",
        className,
      )}
    >
      {children}
    </span>
  );
}

const PLATE_SIZES = {
  xs: { box: "size-[22px] rounded-[6px]", icon: "size-3", mark: "size-3.5" },
  sm: { box: "size-7 rounded-[8px]", icon: "size-3.5", mark: "size-4" },
  md: { box: "size-9 rounded-[10px]", icon: "size-4", mark: "size-5" },
} as const;

function fallbackMarkIcon(mark: string | null | undefined, className: string) {
  switch (mark) {
    case "server":
      return <IconServer aria-hidden className={className} stroke={1.8} />;
    case "cpu":
      return <IconCpu aria-hidden className={className} stroke={1.8} />;
    case "code":
      return <IconCode aria-hidden className={className} stroke={1.8} />;
    case "plug":
      return (
        <IconPlugConnected aria-hidden className={className} stroke={1.8} />
      );
    default:
      return <IconTerminal2 aria-hidden className={className} stroke={1.8} />;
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
 * Brand/transport mark inside a crisp neutral squircle plate (no oklch casts).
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
          "grid shrink-0 place-items-center border border-black/[0.08] bg-white text-primary shadow-[0_1px_2px_rgb(0_0_0/0.06)] dark:text-primary-foreground",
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
        "grid shrink-0 place-items-center border border-hairline bg-secondary text-foreground",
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
