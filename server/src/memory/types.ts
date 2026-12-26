import { z } from "zod";

const text = (max: number) => z.string().trim().min(1).max(max);

export const MEMORY_SCOPES = ["user_global", "bot_private"] as const;
export const memoryScopeSchema = z.enum(MEMORY_SCOPES);
export type MemoryScope = z.infer<typeof memoryScopeSchema>;

export const MEMORY_KINDS = ["semantic", "procedural", "episodic"] as const;
export const memoryKindSchema = z.enum(MEMORY_KINDS);
export type MemoryKind = z.infer<typeof memoryKindSchema>;

export const memoryInputSchema = z
  .object({
    content: text(6000),
    provenance: text(500).default("You"),
    enabled: z.boolean().default(true),
    scope: memoryScopeSchema.default("user_global"),
    kind: memoryKindSchema.default("semantic"),
    pinned: z.boolean().default(false),
    supersedesId: text(128).optional(),
  })
  .strict();

/**
 * Explicit partial update schema (avoiding `.partial()` which re-applies `.default()` values).
 * Provenance is immutable once created.
 */
export const memoryPatchSchema = z
  .object({
    content: text(6000).optional(),
    enabled: z.boolean().optional(),
    reviewState: z.enum(["unreviewed", "confirmed", "edited"]).optional(),
    scope: memoryScopeSchema.optional(),
    kind: memoryKindSchema.optional(),
    pinned: z.boolean().optional(),
  })
  .strict();

export const memorySourceInputSchema = z
  .object({
    agentId: text(128),
    toolRef: text(256),
    title: text(160),
    args: z.record(z.string(), z.unknown()).default({}),
  })
  .strict()
  .refine(
    (input) => JSON.stringify(input.args).length <= 8192,
    "Source settings are too large.",
  );

export class MemoryRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoryRefusedError";
  }
}

export class MemoryUnavailableError extends Error {
  constructor() {
    super("Memory is temporarily unavailable. Try again.");
    this.name = "MemoryUnavailableError";
  }
}

export class MemoryNotFoundError extends Error {
  constructor() {
    super("This memory could not be found.");
    this.name = "MemoryNotFoundError";
  }
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new MemoryRefusedError(
      result.error.issues[0]?.message ?? "Invalid memory.",
    );
  return result.data;
}

export const parseMemoryInput = (input: unknown) =>
  parse(memoryInputSchema, input);

export const parseMemoryPatch = (input: unknown) => {
  const value = parse(memoryPatchSchema, input);
  if (!Object.keys(value).length)
    throw new MemoryRefusedError("Supply a change to this memory.");
  return value;
};

export const parseMemorySourceInput = (input: unknown) =>
  parse(memorySourceInputSchema, input);

export type MemoryInput = z.infer<typeof memoryInputSchema>;
export type MemorySourceInput = z.infer<typeof memorySourceInputSchema>;

export type MemoryRecord = Omit<MemoryInput, "supersedesId"> & {
  id: string;
  ownerUserId: string;
  sourceId: string | null;
  externalId: string | null;
  importDigest: string | null;
  reviewState: "unreviewed" | "confirmed" | "edited";
  formedBy: "person" | "import" | "bot" | "intelligence";
  formedByAgentId: string | null;
  sourceApp: string | null;
  sourceRef: string | null;
  sourceLink: string | null;
  observedAt: Date | null;
  scope: MemoryScope;
  kind: MemoryKind;
  pinned: boolean;
  supersededBy: string | null;
  isActive: boolean;
  deletedAt: Date | null;
  intelligenceMemoryId: string | null;
  intelligenceDigest: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type MemorySource = MemorySourceInput & {
  id: string;
  ownerUserId: string;
  enabled: boolean;
  syncStatus: "idle" | "running" | "succeeded" | "error";
  syncError: string | null;
  lastSyncAt: Date | null;
  nextSyncAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

/** What a Bot says it observed. Provenance is checked by the caller before this reaches the store. */
export const formedMemorySchema = z
  .object({
    content: text(2000),
    sourceApp: text(160),
    sourceLink: z
      .string()
      .trim()
      .max(1000)
      .refine(
        (value) => /^https?:\/\//i.test(value) && URL.canParse(value),
        "Links must be http or https URLs.",
      )
      .optional(),
    observedAt: z.coerce.date().optional(),
    kind: memoryKindSchema.default("semantic"),
    supersedesId: text(128).optional(),
  })
  .strict();

export type FormedMemoryInput = z.input<typeof formedMemorySchema> & {
  agentId: string;
  sourceRef?: string | null;
};

export type FormedMemoryResult = {
  id: string;
  duplicate: boolean;
  forgotten: boolean;
};

export type ImportedMemory = {
  externalId: string;
  content: string;
  provenance: string;
  digest: string;
};

/** One app's default memory source: which action it reads and what the person sees it called. */
export type DefaultSourceCandidate = {
  serverId: string;
  toolRef: string;
  title: string;
};

export type MemoryFormedScope = {
  botId: string;
  heldServerIds: ReadonlySet<string>;
};

export type MemorySourceStore = {
  sources(ownerUserId: string): Promise<MemorySource[]>;
  getSource(ownerUserId: string, id: string): Promise<MemorySource>;
  createSource(ownerUserId: string, input: unknown): Promise<MemorySource>;
  setSourceEnabled(
    ownerUserId: string,
    id: string,
    enabled: boolean,
  ): Promise<MemorySource>;
  removeSource(ownerUserId: string, id: string): Promise<void>;
  dueSources(limit?: number): Promise<MemorySource[]>;
  claimSync(ownerUserId: string, id: string): Promise<MemorySource | null>;
  failSync(ownerUserId: string, id: string, error: string): Promise<void>;
  completeSync(
    ownerUserId: string,
    sourceId: string,
    records: ImportedMemory[],
  ): Promise<void>;
};

export type MemoryStore = MemorySourceStore & {
  list(ownerUserId: string): Promise<MemoryRecord[]>;
  create(ownerUserId: string, input: unknown): Promise<MemoryRecord>;
  formMemory(
    ownerUserId: string,
    input: FormedMemoryInput,
  ): Promise<FormedMemoryResult>;
  update(
    ownerUserId: string,
    id: string,
    input: unknown,
  ): Promise<MemoryRecord>;
  remove(ownerUserId: string, id: string): Promise<void>;
  mirrorPending(limitPeople?: number): Promise<number>;
  retrieve(
    ownerUserId: string,
    eligibleSourceIds: string[],
    search?: string,
    formed?: MemoryFormedScope,
  ): Promise<MemoryRecord[]>;
};

export type MemorySyncResult = {
  imported: number;
  source: MemorySource;
};

export type AvailableMemorySource = {
  ref: string;
  title: string;
  inputSchema: Record<string, unknown>;
  description: string;
};

export type MemoryIngestion = {
  authorize(
    source: Pick<MemorySource, "ownerUserId" | "agentId" | "toolRef">,
  ): Promise<unknown>;
  createSource(ownerUserId: string, input: unknown): Promise<MemorySyncResult>;
  sync(ownerUserId: string, id: string): Promise<MemorySyncResult>;
  syncDue(): Promise<void>;
  recall(
    ownerUserId: string,
    botId: string,
    search?: string,
  ): Promise<MemoryRecord[]>;
  contextFor(ownerUserId: string, botId: string): Promise<string>;
  defaultSourceCandidates(
    ownerUserId: string,
    botId: string,
  ): Promise<DefaultSourceCandidate[]>;
  availableSources(
    ownerUserId: string,
    botId: string,
  ): Promise<AvailableMemorySource[]>;
};
