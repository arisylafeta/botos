import { z } from "zod";

export const BOT_DOCK_LIMITS = {
  maxTodos: 256,
  maxTodoIdChars: 128,
  maxTodoContentChars: 2000,
  maxGoalTitleChars: 240,
  maxGoalContractFieldChars: 1200,
  maxSubgoals: 32,
  maxSubgoalChars: 300,
  minGoalTurns: 1,
  maxGoalTurns: 100,
  defaultGoalTurns: 15,
} as const;

// ── Bot Todos ─────────────────────────────────────────────────────────────────

export const TODO_STATUSES = [
  "pending",
  "in_progress",
  "completed",
  "cancelled",
] as const;

export const TodoStatusSchema = z.enum(TODO_STATUSES);
export type TodoStatus = z.infer<typeof TodoStatusSchema>;

export const TodoItemSchema = z.object({
  id: z.string().trim().min(1).max(BOT_DOCK_LIMITS.maxTodoIdChars),
  content: z.string().trim().min(1).max(BOT_DOCK_LIMITS.maxTodoContentChars),
  status: TodoStatusSchema.default("pending"),
  parent: z
    .string()
    .trim()
    .min(1)
    .max(BOT_DOCK_LIMITS.maxTodoIdChars)
    .optional(),
});
export type TodoItem = z.infer<typeof TodoItemSchema>;

export const TodoMergeItemSchema = z.object({
  id: z.string().trim().min(1).max(BOT_DOCK_LIMITS.maxTodoIdChars),
  content: z
    .string()
    .trim()
    .min(1)
    .max(BOT_DOCK_LIMITS.maxTodoContentChars)
    .optional(),
  status: TodoStatusSchema.optional(),
  parent: z
    .string()
    .trim()
    .min(1)
    .max(BOT_DOCK_LIMITS.maxTodoIdChars)
    .nullable()
    .optional(),
});
export type TodoMergeItem = z.infer<typeof TodoMergeItemSchema>;

export const TodoListToolInputSchema = z.object({
  todos: z.array(TodoMergeItemSchema).max(BOT_DOCK_LIMITS.maxTodos).optional(),
  merge: z.boolean().optional(),
});
export type TodoListToolInput = z.infer<typeof TodoListToolInputSchema>;

export const TodosUpdatedEventSchema = z.object({
  botId: z.string().min(1),
  revision: z.number().int().min(0),
  todos: z.array(TodoItemSchema),
});
export type TodosUpdatedEvent = z.infer<typeof TodosUpdatedEventSchema>;

// ── Bot Goals ─────────────────────────────────────────────────────────────────

export const GOAL_STATUSES = ["active", "paused", "done", "cleared"] as const;
export const GoalStatusSchema = z.enum(GOAL_STATUSES);
export type GoalStatus = z.infer<typeof GoalStatusSchema>;

export const GOAL_VERDICTS = ["continue", "done", "blocked", "wait"] as const;
export const GoalVerdictSchema = z.enum(GOAL_VERDICTS);
export type GoalVerdict = z.infer<typeof GoalVerdictSchema>;

export const GoalContractSchema = z.object({
  outcome: z
    .string()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .default(""),
  verification: z
    .string()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .default(""),
  constraints: z
    .string()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .default(""),
  boundaries: z
    .string()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .default(""),
  stop_when: z
    .string()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .default(""),
});
export type GoalContract = z.infer<typeof GoalContractSchema>;

export const GoalGateSchema = z.object({
  command: z.string().min(1).max(500),
  timeout_seconds: z.number().int().min(1).max(600),
  max_retries: z.number().int().min(0).max(10),
  attempts: z.number().int().min(0),
  last_exit_code: z.number().int().nullable(),
});
export type GoalGate = z.infer<typeof GoalGateSchema>;

export const GoalWaitBarrierSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("until"),
    until_at: z.number().int().positive(),
    reason: z.string().max(400),
  }),
  z.object({
    type: z.literal("session"),
    target: z.string().min(1).max(160),
    reason: z.string().max(400),
  }),
]);
export type GoalWaitBarrier = z.infer<typeof GoalWaitBarrierSchema>;

export const GoalSnapshotSchema = z.object({
  id: z.string().min(1),
  botId: z.string().min(1),
  title: z.string().trim().min(1).max(BOT_DOCK_LIMITS.maxGoalTitleChars),
  status: GoalStatusSchema,
  turns_used: z.number().int().min(0),
  max_turns: z
    .number()
    .int()
    .min(BOT_DOCK_LIMITS.minGoalTurns)
    .max(BOT_DOCK_LIMITS.maxGoalTurns),
  contract: GoalContractSchema,
  subgoals: z
    .array(z.string().trim().min(1).max(BOT_DOCK_LIMITS.maxSubgoalChars))
    .max(BOT_DOCK_LIMITS.maxSubgoals),
  gates: z.array(GoalGateSchema).default([]),
  paused_reason: z.string().max(400).optional(),
  last_verdict: GoalVerdictSchema.optional(),
  last_reason: z.string().max(600).optional(),
  wait_barrier: GoalWaitBarrierSchema.nullable().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type GoalSnapshot = z.infer<typeof GoalSnapshotSchema>;

export const GOAL_CONTROL_ACTIONS = [
  "goal.pause",
  "goal.resume",
  "goal.clear",
  "goal.unwait",
  "subgoal.add",
  "subgoal.remove",
] as const;

export const GoalControlActionSchema = z.enum(GOAL_CONTROL_ACTIONS);
export type GoalControlAction = z.infer<typeof GoalControlActionSchema>;

export const CreateBotGoalInputSchema = z.object({
  title: z.string().trim().min(1).max(BOT_DOCK_LIMITS.maxGoalTitleChars),
  maxTurns: z
    .number()
    .int()
    .min(BOT_DOCK_LIMITS.minGoalTurns)
    .max(BOT_DOCK_LIMITS.maxGoalTurns)
    .default(BOT_DOCK_LIMITS.defaultGoalTurns),
  outcome: z
    .string()
    .trim()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .optional(),
  verification: z
    .string()
    .trim()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .optional(),
  constraints: z
    .string()
    .trim()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .optional(),
  boundaries: z
    .string()
    .trim()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .optional(),
  stopWhen: z
    .string()
    .trim()
    .max(BOT_DOCK_LIMITS.maxGoalContractFieldChars)
    .optional(),
  subgoals: z
    .array(z.string().trim().min(1).max(BOT_DOCK_LIMITS.maxSubgoalChars))
    .max(BOT_DOCK_LIMITS.maxSubgoals)
    .optional(),
});
export type CreateBotGoalInput = z.infer<typeof CreateBotGoalInputSchema>;

export const PatchBotGoalInputSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("goal.pause"),
    reason: z.string().trim().max(400).optional(),
  }),
  z.object({
    action: z.literal("goal.resume"),
    maxTurns: z
      .number()
      .int()
      .min(BOT_DOCK_LIMITS.minGoalTurns)
      .max(BOT_DOCK_LIMITS.maxGoalTurns)
      .optional(),
  }),
  z.object({
    action: z.literal("goal.clear"),
  }),
  z.object({
    action: z.literal("goal.unwait"),
  }),
  z.object({
    action: z.literal("subgoal.add"),
    text: z.string().trim().min(1).max(BOT_DOCK_LIMITS.maxSubgoalChars),
  }),
  z.object({
    action: z.literal("subgoal.remove"),
    index: z
      .number()
      .int()
      .min(0)
      .max(BOT_DOCK_LIMITS.maxSubgoals - 1),
  }),
]);
export type PatchBotGoalInput = z.infer<typeof PatchBotGoalInputSchema>;

// ── Sub-Agents Dock ───────────────────────────────────────────────────────────

export const SUBAGENT_STATUSES = [
  "queued",
  "running",
  "completed",
  "failed",
  "interrupted",
] as const;
export const SubagentStatusSchema = z.enum(SUBAGENT_STATUSES);
export type SubagentStatus = z.infer<typeof SubagentStatusSchema>;

export const SubagentActivityItemSchema = z.object({
  at: z.number(),
  kind: z.enum(["progress", "thinking", "tool", "summary"]),
  text: z.string(),
  isError: z.boolean().optional(),
});
export type SubagentActivityItem = z.infer<typeof SubagentActivityItemSchema>;

export const SubagentOutputTailItemSchema = z.object({
  tool: z.string(),
  preview: z.string(),
  is_error: z.boolean(),
});
export type SubagentOutputTailItem = z.infer<
  typeof SubagentOutputTailItemSchema
>;

export const SubagentDockItemSchema = z.object({
  id: z.string().min(1),
  toolCallId: z.string().min(1),
  parentId: z.string().nullable().default(null),
  depth: z.number().int().min(1).default(1),
  role: z.string().min(1),
  mode: z.enum(["research", "worker"]),
  goal: z.string().min(1),
  taskIndex: z.number().int().min(0).default(0),
  taskCount: z.number().int().min(1).default(1),
  status: SubagentStatusSchema,
  startedAt: z.number(),
  updatedAt: z.number(),
  model: z.string().optional(),
  durationSeconds: z.number().optional(),
  inputTokens: z.number().int().min(0).optional(),
  outputTokens: z.number().int().min(0).optional(),
  toolCount: z.number().int().min(0).optional(),
  filesRead: z.array(z.string()).default([]),
  filesWritten: z.array(z.string()).default([]),
  currentTool: z.string().optional(),
  activity: z.array(SubagentActivityItemSchema).default([]),
  outputTail: z.array(SubagentOutputTailItemSchema).default([]),
  summary: z.string().optional(),
});
export type SubagentDockItem = z.infer<typeof SubagentDockItemSchema>;

// ── Combined Bot Dock State ───────────────────────────────────────────────────

export const BotDockStateSchema = z.object({
  botId: z.string().min(1),
  goal: GoalSnapshotSchema.nullable(),
  todos: z.array(TodoItemSchema),
  revision: z.number().int().min(0),
});
export type BotDockState = z.infer<typeof BotDockStateSchema>;
