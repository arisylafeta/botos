import { runTimeZone } from "@openbot/shared/person-time-zone";
import { currentApprovalContext } from "@openbot/toolkit/continuation";
import { cutAtCodeUnits } from "../channels/text";
import { appsPage } from "../edition";
import {
  callGoalTool,
  GOAL_TOOLS,
  isGoalTool,
} from "../responsibilities/chat-tools";
import {
  callTriggerTool,
  isTriggerTool,
  TRIGGER_TOOLS,
} from "../responsibilities/trigger-tools";
import {
  ResponsibilityNotFoundError,
  ResponsibilityRefusedError,
} from "../responsibilities/types";
import {
  MAX_RUN_ERROR,
  type Routine,
  RoutineNotFoundError,
  type RoutinePatch,
  RoutineRefusedError,
  type RoutineStore,
  type RoutineSummary,
} from "../routines/store";
import * as self from "./builtin-routines";
import { ROUTINE_TOOLS } from "./builtin-routines-schemas";
import type { McpCallResult, McpTool } from "./connector-types";
import { MAX_RESULT_CHARS } from "./mcp";
import { registerTransport } from "./transport";

export type RoutineTools = Pick<
  RoutineStore,
  "create" | "listFor" | "update" | "remove"
>;

let installed: RoutineTools | null = null;

export function useRoutineTools(tools: RoutineTools | null): void {
  installed = tools;
}

type Connection = {
  url: string;
  token?: string;
  actorId?: string;
  botId?: string;
  threadId?: string;
};

export async function listTools(): Promise<McpTool[]> {
  return [...ROUTINE_TOOLS, ...TRIGGER_TOOLS, ...GOAL_TOOLS].map((tool) => ({
    ...tool,
  }));
}

export const listNeedsCredential = false;
export const listIsThisCode = true;

const failure = (message: string): McpCallResult => ({
  text: message,
  isError: true,
  truncated: false,
});

function asResult(text: string): McpCallResult {
  if (text.length <= MAX_RESULT_CHARS) {
    return { text, isError: false, truncated: false };
  }
  return {
    text: `${cutAtCodeUnits(text, MAX_RESULT_CHARS)}\n\n[truncated: the tool returned ${text.length} characters]`,
    isError: false,
    truncated: true,
  };
}

function stringArg(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function channelOf(summary: RoutineSummary): string {
  const title = summary.channelTitle
    ? `"${summary.channelTitle}"`
    : summary.channelName;
  if (summary.channelDeleted) {
    return `${title ?? "a conversation"} (which no longer exists, so it cannot post)`;
  }
  return title ?? summary.channelId;
}

function lastRunOf(summary: RoutineSummary): string {
  const run = summary.lastRun;
  if (!run) return "never run";
  if (!run.finishedAt) return "running now";
  return `last ran ${run.finishedAt.toISOString()}${run.status ? ` (${run.status})` : ""}`;
}

type Clock = { now: Date; timeZone: string | undefined };

function clockOfRun(): Clock {
  return {
    now: new Date(),
    timeZone: runTimeZone(currentApprovalContext()?.forwardedProps),
  };
}

function onClock(at: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZoneName: "short",
    }).formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((entry) => entry.type === type)?.value ?? "";
    const zone = part("timeZoneName");
    return `${part("weekday")}, ${part("month")} ${part("day")}, ${part("year")} at ${part("hour")}:${part("minute")} ${part("dayPeriod")} ${zone === timeZone ? zone : `${zone} (${timeZone})`}`;
  } catch {
    return at.toISOString();
  }
}

const plural = (count: number, unit: string) =>
  `${count} ${unit}${count === 1 ? "" : "s"}`;

function fromNow(at: Date, now: Date): string {
  const minutes = Math.round((at.getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "due now";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const [larger, smaller] =
    days > 0
      ? [plural(days, "day"), hours > 0 ? plural(hours, "hour") : null]
      : hours > 0
        ? [plural(hours, "hour"), rest > 0 ? plural(rest, "minute") : null]
        : [plural(rest, "minute"), null];
  return `${smaller ? `${larger} and ${smaller}` : larger} from now`;
}

function nextRunOf(summary: RoutineSummary, clock: Clock): string {
  const at = summary.nextRunAt;
  return `next run ${onClock(at, clock.timeZone ?? summary.timezone)}, ${fromNow(at, clock.now)}`;
}

const ID_LABEL = "id for your routine tools only, never shown to the person";

function inWords(summary: RoutineSummary, clock: Clock): string {
  const parts = [
    `${summary.schedule} (${summary.timezone})`,
    `in ${channelOf(summary)}`,
    summary.enabled ? nextRunOf(summary, clock) : "next when switched back on",
    lastRunOf(summary),
    `${ID_LABEL}: ${summary.id}`,
  ];
  if (!summary.enabled) parts.push("switched off");
  const named = summary.title
    ? `"${summary.title}", instruction "${summary.instruction}"`
    : `"${summary.instruction}"`;
  return `${named} — ${parts.join(" · ")}`;
}

async function describeWritten(
  tools: RoutineTools,
  routine: Routine,
  ownerUserId: string,
  opening: string,
  fallbackOpening: string,
): Promise<McpCallResult> {
  let summary: RoutineSummary | undefined;
  try {
    summary = (await tools.listFor(ownerUserId)).find(
      (candidate) => candidate.id === routine.id,
    );
  } catch {}
  return asResult(
    summary
      ? `${opening} ${inWords(summary, clockOfRun())}`
      : `${fallbackOpening} Its id, for your routine tools only and never shown to the person, is ${routine.id}.`,
  );
}

export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const ownerUserId = connection.actorId?.trim();
  if (!ownerUserId) {
    return failure(
      "A routine belongs to somebody, and this run is not attributed to anybody.",
    );
  }
  const agentId = connection.botId?.trim();
  if (!agentId) {
    return failure("A routine runs as a Bot, and this run does not name one.");
  }
  if (isTriggerTool(toolName)) {
    try {
      return asResult(
        await callTriggerTool(ownerUserId, agentId, toolName, args),
      );
    } catch (error) {
      if (error instanceof ResponsibilityRefusedError) {
        return failure(error.message);
      }
      if (error instanceof ResponsibilityNotFoundError) {
        return failure(
          "There is no trigger or goal of yours with that id for me.",
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      return failure(Array.from(message).slice(0, MAX_RUN_ERROR).join(""));
    }
  }
  if (isGoalTool(toolName)) {
    try {
      const answer = await callGoalTool(
        {
          ownerUserId,
          agentId,
          threadId: connection.threadId?.trim() || undefined,
        },
        toolName,
        args,
      );
      return answer.startsWith("Refused.")
        ? failure(answer.slice("Refused.".length).trim())
        : asResult(answer);
    } catch (error) {
      if (
        error instanceof RoutineRefusedError ||
        error instanceof ResponsibilityRefusedError
      ) {
        return failure(error.message);
      }
      if (error instanceof ResponsibilityNotFoundError) {
        return failure("There is no goal of yours with that id for me.");
      }
      const message = error instanceof Error ? error.message : String(error);
      return failure(Array.from(message).slice(0, MAX_RUN_ERROR).join(""));
    }
  }
  const tools = installed;
  if (!tools) {
    return failure("Routines is not available in this deployment.");
  }
  try {
    if (toolName === "create_routine") {
      const instruction = stringArg(args, "instruction");
      if (!instruction) {
        return failure("A routine needs an instruction to carry out.");
      }
      const cron = stringArg(args, "cron");
      if (!cron) {
        return failure(
          "A routine needs a schedule: five cron fields, `minute hour day-of-month month day-of-week`.",
        );
      }
      const routine = await tools.create({
        ownerUserId,
        agentId,
        instruction,
        title: stringArg(args, "title"),
        goalId: stringArg(args, "goalId")?.trim(),
        cron,
        timezone:
          stringArg(args, "timezone") ??
          runTimeZone(currentApprovalContext()?.forwardedProps),
        channelId: stringArg(args, "channelId"),
        threadId: connection.threadId?.trim() || undefined,
      });
      return await describeWritten(
        tools,
        routine,
        ownerUserId,
        "That routine is set:",
        "That routine is set.",
      );
    }
    if (toolName === "list_routines") {
      const summaries = await tools.listFor(ownerUserId);
      if (summaries.length === 0) {
        return asResult("You have no routines set up.");
      }
      const clock = clockOfRun();
      return asResult(
        summaries.map((one) => `- ${inWords(one, clock)}`).join("\n"),
      );
    }
    if (toolName === "update_routine") {
      const id = stringArg(args, "id");
      if (!id) {
        return failure(
          "Say which routine to change, by the id from list_routines.",
        );
      }
      const patch: RoutinePatch = {};
      const title = stringArg(args, "title");
      if (title !== undefined) patch.title = title;
      const instruction = stringArg(args, "instruction");
      if (instruction !== undefined) patch.instruction = instruction;
      const cron = stringArg(args, "cron");
      if (cron !== undefined) patch.cron = cron;
      const timezone = stringArg(args, "timezone");
      if (timezone !== undefined) patch.timezone = timezone;
      const channelId = stringArg(args, "channelId");
      if (channelId !== undefined) patch.channelId = channelId;
      const goalId = stringArg(args, "goalId")?.trim();
      if (goalId !== undefined) patch.goalId = goalId;
      if (typeof args.enabled === "boolean") patch.enabled = args.enabled;
      if (Object.keys(patch).length === 0) {
        return failure("Say what to change about that routine.");
      }
      const routine = await tools.update(ownerUserId, id, patch);
      return await describeWritten(
        tools,
        routine,
        ownerUserId,
        "That routine now reads:",
        "That routine is updated.",
      );
    }
    if (toolName === "delete_routine") {
      const id = stringArg(args, "id");
      if (!id) {
        return failure(
          "Say which routine to delete, by the id from list_routines.",
        );
      }
      await tools.remove(ownerUserId, id);
      return asResult("That routine is deleted. It will not run again.");
    }
    return failure(
      `${toolName} is not a tool Routines implements. The stored tool list is out of date; refresh it on the ${appsPage()} page.`,
    );
  } catch (error) {
    if (error instanceof RoutineRefusedError) return failure(error.message);
    if (error instanceof RoutineNotFoundError) {
      return failure("There is no routine of yours with that id.");
    }
    const message = error instanceof Error ? error.message : String(error);
    return failure(Array.from(message).slice(0, MAX_RUN_ERROR).join(""));
  }
}

registerTransport("builtin-routines", self);
