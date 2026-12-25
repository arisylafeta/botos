import {
  IconCheck,
  IconChevronDown,
  IconCornerDownRight,
  IconSend,
  IconX,
} from "@tabler/icons-react";
import { useState } from "react";
import { CRISP_CARD_SURFACE } from "@/components/connections/liquid-parts";
import { PrimaryButton, SecondaryGlassButton } from "@/components/liquid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  type BackgroundAgentDriverId,
  type DiffSummary,
  driverTransportLabel,
  type SessionStatus,
  type SessionStepEntry,
} from "@/lib/background-agents";
import { cn } from "@/lib/utils";
import {
  AgentMarkPlate,
  BgStatusPill,
  type BgTone,
  formatCostUsd,
  inferMarkForAgent,
  TransportChip,
} from "./bg-parts";

export interface BackgroundRunCardProps {
  sessionId: string;
  agentName: string;
  agentMark?: string | null;
  driver?: BackgroundAgentDriverId;
  branch?: string | null;
  elapsedLabel?: string;
  costUsdMicros?: number;
  status: SessionStatus;
  rollingSummary?: string;
  steps?: readonly SessionStepEntry[];
  diffSummary?: DiffSummary | null;
  diffFilePath?: string;
  diffLines?: readonly { kind: "add" | "del" | "ctx"; text: string }[];
  defaultExpanded?: boolean;
  busy?: boolean;
  onSteer?: (sessionId: string, instruction: string) => void | Promise<void>;
  onCancel?: (sessionId: string) => void | Promise<void>;
}

function statusPillForSession(status: SessionStatus): {
  label: string;
  tone: BgTone;
  pulse: boolean;
} {
  switch (status) {
    case "running":
    case "active":
      return { label: "Running", tone: "accent", pulse: true };
    case "waiting_permission":
    case "waiting_human":
    case "waiting_bot":
      return { label: "Needs decision", tone: "warning", pulse: true };
    case "completed":
      return { label: "Completed", tone: "success", pulse: false };
    case "failed":
      return { label: "Failed", tone: "danger", pulse: false };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral", pulse: false };
  }
}

/**
 * Expandable inline `BackgroundRunCard` rendered directly inside Bot conversations whenever a Bot
 * delegates or checks a long-running Background Agent task.
 *
 * Displays live progress steps, ground-truth git diff summary, and inline Mid-Run Steer / Cancel
 * controls using SupaBots `.liquid-surface` + smooth 0fr -> 1fr accordion disclosure.
 */
export function BackgroundRunCard({
  sessionId,
  agentName,
  agentMark,
  driver = "acp_stdio",
  branch,
  elapsedLabel,
  costUsdMicros,
  status,
  rollingSummary,
  steps = [],
  diffSummary,
  diffFilePath,
  diffLines = [],
  defaultExpanded = false,
  busy = false,
  onSteer,
  onCancel,
}: BackgroundRunCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [steerOpen, setSteerOpen] = useState(false);
  const [steerText, setSteerText] = useState("");
  const [steerPending, setSteerPending] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [localSteerNotes, setLocalSteerNotes] = useState<
    Array<{ id: string; text: string }>
  >([]);

  const badge = statusPillForSession(status);
  const isTerminal =
    status === "completed" || status === "failed" || status === "cancelled";
  const effectiveBusy = busy || steerPending || cancelPending;

  const handleSteerSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = steerText.trim();
    if (!trimmed || effectiveBusy) return;
    setActionError(null);
    setSteerPending(true);
    try {
      await onSteer?.(sessionId, trimmed);
      setLocalSteerNotes((prev) => [
        ...prev,
        { id: `${Date.now()}-${prev.length}`, text: trimmed },
      ]);
      setSteerText("");
      setSteerOpen(false);
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Couldn't send mid-run steer instruction.",
      );
    } finally {
      setSteerPending(false);
    }
  };

  const handleCancelClick = async () => {
    if (effectiveBusy) return;
    setActionError(null);
    setCancelPending(true);
    try {
      await onCancel?.(sessionId);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Couldn't cancel background run.",
      );
    } finally {
      setCancelPending(false);
    }
  };

  return (
    <section
      aria-label={`Background run on ${agentName}`}
      className={cn(CRISP_CARD_SURFACE, "my-2 overflow-hidden")}
      data-session-id={sessionId}
      data-slot="background-run-card"
    >
      <button
        aria-expanded={expanded}
        className="flex w-full cursor-pointer flex-wrap items-center gap-2 px-3 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-(--focus-ring)"
        onClick={() => setExpanded((was) => !was)}
        type="button"
      >
        <AgentMarkPlate
          mark={inferMarkForAgent({ mark: agentMark, driver })}
          name={agentName}
          size="xs"
        />
        <span className="font-semibold text-[13px] text-foreground">
          {agentName}
        </span>
        {branch ? <TransportChip mono>{branch}</TransportChip> : null}

        <span className="ml-auto inline-flex items-center gap-2">
          {elapsedLabel ? (
            <span className="font-mono text-[11.5px] tabular-nums text-muted-foreground">
              {elapsedLabel}
            </span>
          ) : null}
          {costUsdMicros !== undefined && costUsdMicros > 0 ? (
            <span className="font-mono text-[11.5px] tabular-nums text-muted-foreground">
              {formatCostUsd(costUsdMicros)}
            </span>
          ) : null}
          <BgStatusPill dot pulse={badge.pulse} tone={badge.tone}>
            {badge.label}
          </BgStatusPill>
          <IconChevronDown
            aria-hidden
            className={cn(
              "size-3.5 text-muted-foreground transition-transform duration-fast",
              expanded && "rotate-180",
            )}
            stroke={2}
          />
        </span>
      </button>

      {/* Quiet 1-2 line preview when collapsed */}
      {!expanded && rollingSummary ? (
        <div
          className="px-3 pb-2.5 text-[12px] text-muted-foreground leading-[1.4]"
          data-slot="bg-run-rolling-preview"
        >
          <p className="truncate">{rollingSummary}</p>
        </div>
      ) : null}

      {/* Smooth expandable body */}
      <div
        className="grid transition-[grid-template-rows] duration-base ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: expanded ? "1fr" : "0fr" }}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col gap-2.5 px-3 pb-3">
            {/* Live progress steps */}
            {steps.length > 0 || localSteerNotes.length > 0 ? (
              <div className="liquid-inset flex flex-col gap-1.5 rounded-[10px] border border-hairline px-3 py-2.5 text-[12px]">
                {steps.map((step) => (
                  <div className="flex items-start gap-2" key={step.id}>
                    {step.status === "failed" ? (
                      <IconX
                        className="mt-0.5 size-3.5 shrink-0 text-destructive"
                        stroke={2.2}
                      />
                    ) : step.status === "steered" ? (
                      <IconCornerDownRight
                        className="mt-0.5 size-3.5 shrink-0 text-ring"
                        stroke={2.2}
                      />
                    ) : (
                      <IconCheck
                        className="mt-0.5 size-3.5 shrink-0 text-success"
                        stroke={2.4}
                      />
                    )}
                    <span className="min-w-0 flex-1 break-words text-foreground">
                      {step.text}
                    </span>
                  </div>
                ))}
                {localSteerNotes.map((note) => (
                  <div className="flex items-start gap-2" key={note.id}>
                    <IconCornerDownRight
                      className="mt-0.5 size-3.5 shrink-0 text-ring"
                      stroke={2.2}
                    />
                    <span className="min-w-0 flex-1 break-words text-foreground">
                      Steered: “{note.text}”
                    </span>
                  </div>
                ))}
              </div>
            ) : null}

            {/* Ground-truth git diff summary & optional hunk preview */}
            {diffSummary || diffLines.length > 0 ? (
              <div
                className="overflow-x-auto rounded-[9px] border border-hairline bg-background px-3 py-2 font-mono text-[11px] leading-[1.5]"
                data-slot="bg-run-diff-box"
              >
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
                  <span>{diffFilePath ?? "Ground-truth git diff"}</span>
                  {diffSummary ? (
                    <span className="tabular-nums">
                      <span className="text-success">
                        +{diffSummary.insertions}
                      </span>{" "}
                      <span className="text-destructive">
                        −{diffSummary.deletions}
                      </span>{" "}
                      · {diffSummary.filesChanged}{" "}
                      {diffSummary.filesChanged === 1 ? "file" : "files"}
                    </span>
                  ) : null}
                </div>
                {diffLines.map((line) => (
                  <div
                    className={cn(
                      "whitespace-pre",
                      line.kind === "add" && "text-success",
                      line.kind === "del" && "text-destructive",
                      line.kind === "ctx" && "text-muted-foreground",
                    )}
                    key={`${sessionId}-${line.kind}-${line.text}`}
                  >
                    {line.text}
                  </div>
                ))}
              </div>
            ) : null}

            {/* Footer: session metadata + inline Steer / Cancel controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <span className="text-[11.5px] text-muted-foreground">
                Session <code className="font-mono">{sessionId}</code> ·{" "}
                {driverTransportLabel(driver)}
              </span>

              {!isTerminal ? (
                <div className="flex items-center gap-1.5">
                  {onSteer ? (
                    <SecondaryGlassButton
                      className="h-7 px-2.5 text-[12px]"
                      disabled={effectiveBusy}
                      onClick={() => {
                        setActionError(null);
                        setSteerOpen((was) => !was);
                      }}
                      size="sm"
                    >
                      Steer
                    </SecondaryGlassButton>
                  ) : null}
                  {onCancel ? (
                    <Button
                      className="h-7 px-2.5 text-[12px]"
                      disabled={effectiveBusy}
                      onClick={() => void handleCancelClick()}
                      size="xs"
                      type="button"
                      variant="destructive"
                    >
                      {cancelPending ? "Cancelling…" : "Cancel"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>

            {actionError ? (
              <p className="text-[11.5px] text-destructive" role="alert">
                {actionError}
              </p>
            ) : null}

            {steerOpen && !isTerminal ? (
              <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => void handleSteerSubmit(e)}
              >
                <Input
                  aria-label={`Send mid-run instruction to ${agentName}`}
                  autoFocus
                  className="h-8 text-[12.5px]"
                  disabled={effectiveBusy}
                  onChange={(e) => setSteerText(e.target.value)}
                  placeholder={`Send mid-run instruction to ${agentName}…`}
                  value={steerText}
                />
                <PrimaryButton
                  className="h-8 px-3 text-[12px]"
                  disabled={effectiveBusy || !steerText.trim()}
                  icon={<IconSend className="size-3.5" />}
                  size="sm"
                  type="submit"
                >
                  {steerPending ? "Sending…" : "Send"}
                </PrimaryButton>
              </form>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

export interface ParsedBackgroundRunTool {
  sessionId: string;
  agentName: string;
  branch?: string;
  status: SessionStatus;
  summary?: string;
  diffSummary?: DiffSummary | null;
}

/**
 * Extracts structured run metadata from `message_background_agent` or `check_background_agent`
 * tool call payloads so `chat-transcript.tsx` can render an inline `BackgroundRunCard`.
 */
export function parseBackgroundRunToolCall(
  name: string,
  argsRaw?: string,
  resultRaw?: string,
): ParsedBackgroundRunTool | null {
  if (
    name !== "message_background_agent" &&
    name !== "check_background_agent"
  ) {
    return null;
  }
  let args: Record<string, unknown> = {};
  let res: Record<string, unknown> = {};
  try {
    if (argsRaw) args = JSON.parse(argsRaw) as Record<string, unknown>;
  } catch {
    // ignore partial JSON while streaming
  }
  try {
    if (resultRaw) res = JSON.parse(resultRaw) as Record<string, unknown>;
  } catch {
    // ignore non-JSON tool output
  }

  const sessionId =
    (typeof res.sessionId === "string" && res.sessionId) ||
    (typeof res.session_id === "string" && res.session_id) ||
    (typeof args.session_id === "string" && args.session_id) ||
    "";
  if (!sessionId) return null;

  const agentName =
    (typeof res.agent === "string" && res.agent) ||
    (typeof args.agent === "string" && args.agent) ||
    "Background Agent";
  const branch = typeof res.branch === "string" ? res.branch : undefined;
  const rawStatus = typeof res.status === "string" ? res.status : "running";
  const status: SessionStatus =
    rawStatus === "completed" ||
    rawStatus === "failed" ||
    rawStatus === "cancelled" ||
    rawStatus === "waiting_permission" ||
    rawStatus === "waiting_bot" ||
    rawStatus === "waiting_human"
      ? rawStatus
      : "running";

  const summary =
    (typeof res.summary === "string" && res.summary) ||
    (typeof args.title === "string" && args.title) ||
    (typeof args.message === "string" && args.message.slice(0, 140)) ||
    undefined;

  const diffRaw = res.diff_summary ?? res.diffSummary;
  const diffSummary =
    diffRaw && typeof diffRaw === "object" ? (diffRaw as DiffSummary) : null;

  return {
    sessionId,
    agentName,
    branch,
    status,
    summary,
    diffSummary,
  };
}
