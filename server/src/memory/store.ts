import { createHash, randomUUID } from "node:crypto";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import type { Database } from "../db/client";
import { personalMemories } from "../db/schema/memory";
import { createMemorySourceStore } from "./source-store";
import {
  type FormedMemoryInput,
  formedMemorySchema,
  type MemoryFormedScope,
  MemoryNotFoundError,
  type MemoryRecord,
  MemoryRefusedError,
  type MemoryStore,
  parseMemoryInput,
  parseMemoryPatch,
} from "./types";

export type { MemoryStore } from "./types";

/**
 * Pure visibility check mirroring `eligibleRows()` SQL predicates for isolated unit tests.
 * - Inactive, disabled, or soft-deleted rows are never visible.
 * - `user_global` rows are visible to EVERY Bot of that owner ONLY when `sourceRef === null && sourceId === null`
 *   (strictly preserving app-revocation security).
 * - Bot-formed private rows are visible only to `formedByAgentId === botId` while that Bot still holds `sourceRef`.
 * - Imported rows are visible only when their `sourceId` is in `eligibleSourceIds`.
 */
export function isMemoryEligibleForBot(
  row: Pick<
    MemoryRecord,
    | "ownerUserId"
    | "enabled"
    | "isActive"
    | "deletedAt"
    | "scope"
    | "formedBy"
    | "formedByAgentId"
    | "sourceRef"
    | "sourceId"
  >,
  query: {
    ownerUserId: string;
    botId?: string;
    eligibleSourceIds?: ReadonlySet<string>;
    heldServerIds?: ReadonlySet<string>;
  },
): boolean {
  if (row.ownerUserId !== query.ownerUserId) return false;
  if (!row.enabled || !row.isActive || row.deletedAt !== null) return false;

  if (
    row.scope === "user_global" &&
    row.sourceRef === null &&
    row.sourceId === null
  ) {
    return true;
  }

  if (row.formedBy === "import") {
    return Boolean(row.sourceId && query.eligibleSourceIds?.has(row.sourceId));
  }

  if (row.formedBy === "bot" && query.botId) {
    if (row.formedByAgentId !== query.botId) return false;
    if (row.sourceRef === null) return true;
    const serverId = row.sourceRef.split("/")[0] ?? "";
    return Boolean(serverId && query.heldServerIds?.has(serverId));
  }

  return false;
}

/**
 * Pure priority ordering matching `eligibleRows()`:
 * 1. Pinned `procedural` standing rules first
 * 2. Other pinned memories
 * 3. Most recently updated
 */
export function sortMemoriesForPrompt<
  T extends Pick<MemoryRecord, "pinned" | "kind" | "updatedAt">,
>(rows: readonly T[]): T[] {
  const rank = (row: T) =>
    row.pinned && row.kind === "procedural" ? 0 : row.pinned ? 1 : 2;
  return [...rows].sort((a, b) => {
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return b.updatedAt.getTime() - a.updatedAt.getTime();
  });
}

/**
 * Postgres-backed personal memory store: owner-scoped memories, Bot observations,
 * standing rules, and connected-app memory sources.
 */
export function createMemoryStore(database: Database): MemoryStore {
  const sourceStore = createMemorySourceStore(database);
  const priorityOrder = sql`CASE WHEN ${personalMemories.pinned} AND ${personalMemories.kind} = 'procedural' THEN 0 WHEN ${personalMemories.pinned} THEN 1 ELSE 2 END`;

  function eligibleRows(
    ownerUserId: string,
    eligibleSourceIds: string[],
    formed: MemoryFormedScope | undefined,
    term: string,
  ) {
    const held = [...(formed?.heldServerIds ?? [])];
    const userGlobalVisible = and(
      eq(personalMemories.scope, "user_global"),
      isNull(personalMemories.sourceRef),
      isNull(personalMemories.sourceId),
    );
    const formedByThisBot = formed
      ? and(
          eq(personalMemories.formedBy, "bot"),
          eq(personalMemories.formedByAgentId, formed.botId),
          or(
            isNull(personalMemories.sourceRef),
            held.length > 0
              ? inArray(
                  sql<string>`split_part(${personalMemories.sourceRef}, '/', 1)`,
                  held,
                )
              : sql`false`,
          ),
        )
      : undefined;
    const importedSourceVisible =
      eligibleSourceIds.length > 0
        ? and(
            eq(personalMemories.formedBy, "import"),
            inArray(personalMemories.sourceId, eligibleSourceIds),
          )
        : undefined;
    const visibilityClauses = [
      userGlobalVisible,
      ...(formedByThisBot ? [formedByThisBot] : []),
      ...(importedSourceVisible ? [importedSourceVisible] : []),
    ];
    return database
      .select()
      .from(personalMemories)
      .where(
        and(
          eq(personalMemories.ownerUserId, ownerUserId),
          eq(personalMemories.enabled, true),
          eq(personalMemories.isActive, true),
          isNull(personalMemories.deletedAt),
          or(...visibilityClauses),
          term
            ? sql`strpos(lower(${personalMemories.content}), lower(${term})) > 0`
            : undefined,
        ),
      )
      .orderBy(priorityOrder, desc(personalMemories.updatedAt))
      .limit(40);
  }

  return {
    ...sourceStore,
    async list(ownerUserId: string): Promise<MemoryRecord[]> {
      return database
        .select()
        .from(personalMemories)
        .where(
          and(
            eq(personalMemories.ownerUserId, ownerUserId),
            eq(personalMemories.isActive, true),
            isNull(personalMemories.deletedAt),
          ),
        )
        .orderBy(priorityOrder, desc(personalMemories.updatedAt))
        .limit(500);
    },
    async create(ownerUserId: string, input: unknown) {
      const { supersedesId, ...parsed } = parseMemoryInput(input);
      if (parsed.scope === "bot_private") {
        throw new MemoryRefusedError(
          "Personal memories not tied to a specific Bot are shared across all your Bots.",
        );
      }
      const newId = randomUUID();
      return database.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(personalMemories)
          .values({
            id: newId,
            ownerUserId,
            ...parsed,
            reviewState: "confirmed",
          })
          .returning();
        if (!inserted) throw new Error("Memory insert returned no row.");
        if (supersedesId) {
          const [superseded] = await tx
            .update(personalMemories)
            .set({
              isActive: false,
              supersededBy: newId,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(personalMemories.id, supersedesId),
                eq(personalMemories.ownerUserId, ownerUserId),
                eq(personalMemories.isActive, true),
                isNull(personalMemories.deletedAt),
              ),
            )
            .returning({ id: personalMemories.id });
          if (!superseded) throw new MemoryNotFoundError();
        }
        return inserted;
      });
    },
    async formMemory(ownerUserId: string, input: FormedMemoryInput) {
      const parsed = formedMemorySchema.safeParse({
        content: input.content,
        sourceApp: input.sourceApp,
        ...(input.sourceLink ? { sourceLink: input.sourceLink } : {}),
        ...(input.observedAt ? { observedAt: input.observedAt } : {}),
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.supersedesId ? { supersedesId: input.supersedesId } : {}),
      });
      if (!parsed.success)
        throw new MemoryRefusedError(
          parsed.error.issues[0]?.message ?? "Invalid memory.",
        );
      const digest = createHash("sha256")
        .update(parsed.data.content.toLocaleLowerCase())
        .digest("hex");
      const [existing] = await database
        .select({
          id: personalMemories.id,
          deletedAt: personalMemories.deletedAt,
          isActive: personalMemories.isActive,
        })
        .from(personalMemories)
        .where(
          and(
            eq(personalMemories.ownerUserId, ownerUserId),
            eq(personalMemories.formedBy, "bot"),
            eq(personalMemories.importDigest, digest),
            or(
              eq(personalMemories.formedByAgentId, input.agentId),
              isNotNull(personalMemories.deletedAt),
            ),
          ),
        )
        .orderBy(sql`${personalMemories.deletedAt} IS NULL`)
        .limit(1);
      if (existing) {
        if (existing.deletedAt || existing.isActive) {
          return {
            id: existing.id,
            duplicate: true,
            forgotten: !!existing.deletedAt,
          };
        }
        const now = new Date();
        await database.transaction(async (tx) => {
          await tx
            .update(personalMemories)
            .set({
              isActive: true,
              supersededBy: null,
              kind: parsed.data.kind,
              updatedAt: now,
            })
            .where(
              and(
                eq(personalMemories.id, existing.id),
                eq(personalMemories.ownerUserId, ownerUserId),
                isNull(personalMemories.deletedAt),
              ),
            );
          if (
            parsed.data.supersedesId &&
            parsed.data.supersedesId !== existing.id
          ) {
            const [superseded] = await tx
              .update(personalMemories)
              .set({
                isActive: false,
                supersededBy: existing.id,
                updatedAt: now,
              })
              .where(
                and(
                  eq(personalMemories.id, parsed.data.supersedesId),
                  eq(personalMemories.ownerUserId, ownerUserId),
                  eq(personalMemories.formedBy, "bot"),
                  eq(personalMemories.formedByAgentId, input.agentId),
                  eq(personalMemories.isActive, true),
                  isNull(personalMemories.deletedAt),
                ),
              )
              .returning({ id: personalMemories.id });
            if (!superseded) throw new MemoryNotFoundError();
          }
        });
        return { id: existing.id, duplicate: false, forgotten: false };
      }
      const observedAt = parsed.data.observedAt ?? new Date();
      const newId = randomUUID();
      const row = await database.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(personalMemories)
          .values({
            id: newId,
            ownerUserId,
            content: parsed.data.content,
            provenance:
              `${parsed.data.sourceApp}${parsed.data.sourceLink ? ` (${parsed.data.sourceLink})` : ""}, observed ${observedAt.toISOString()}`.slice(
                0,
                500,
              ),
            reviewState: "unreviewed",
            formedBy: "bot",
            formedByAgentId: input.agentId,
            sourceApp: parsed.data.sourceApp,
            sourceRef: input.sourceRef ?? null,
            sourceLink: parsed.data.sourceLink ?? null,
            observedAt,
            scope: "bot_private",
            kind: parsed.data.kind,
            pinned: false,
            importDigest: digest,
          })
          .onConflictDoNothing({
            target: [
              personalMemories.ownerUserId,
              personalMemories.formedByAgentId,
              personalMemories.importDigest,
            ],
            where: sql`${personalMemories.formedBy} = 'bot'`,
          })
          .returning({ id: personalMemories.id });
        if (inserted && parsed.data.supersedesId) {
          const [superseded] = await tx
            .update(personalMemories)
            .set({
              isActive: false,
              supersededBy: inserted.id,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(personalMemories.id, parsed.data.supersedesId),
                eq(personalMemories.ownerUserId, ownerUserId),
                eq(personalMemories.formedBy, "bot"),
                eq(personalMemories.formedByAgentId, input.agentId),
                eq(personalMemories.isActive, true),
                isNull(personalMemories.deletedAt),
              ),
            )
            .returning({ id: personalMemories.id });
          if (!superseded) throw new MemoryNotFoundError();
        }
        return inserted;
      });
      if (row) return { id: row.id, duplicate: false, forgotten: false };
      const [raced] = await database
        .select({
          id: personalMemories.id,
          deletedAt: personalMemories.deletedAt,
        })
        .from(personalMemories)
        .where(
          and(
            eq(personalMemories.ownerUserId, ownerUserId),
            eq(personalMemories.formedBy, "bot"),
            eq(personalMemories.formedByAgentId, input.agentId),
            eq(personalMemories.importDigest, digest),
          ),
        )
        .limit(1);
      if (!raced) throw new Error("Memory insert returned no row.");
      return { id: raced.id, duplicate: true, forgotten: !!raced.deletedAt };
    },
    async update(
      ownerUserId: string,
      id: string,
      input: unknown,
    ): Promise<MemoryRecord> {
      const patch = parseMemoryPatch(input);
      if (patch.scope !== undefined || patch.pinned === true) {
        const [current] = await database
          .select({
            id: personalMemories.id,
            sourceRef: personalMemories.sourceRef,
            sourceId: personalMemories.sourceId,
            formedByAgentId: personalMemories.formedByAgentId,
          })
          .from(personalMemories)
          .where(
            and(
              eq(personalMemories.id, id),
              eq(personalMemories.ownerUserId, ownerUserId),
              eq(personalMemories.isActive, true),
              isNull(personalMemories.deletedAt),
            ),
          )
          .limit(1);
        if (!current) throw new MemoryNotFoundError();
        if (
          patch.scope === "user_global" &&
          (current.sourceRef !== null || current.sourceId !== null)
        ) {
          throw new MemoryRefusedError(
            "App-sourced memories stay scoped to the Bot that holds that app.",
          );
        }
        if (patch.scope === "bot_private" && current.formedByAgentId === null) {
          throw new MemoryRefusedError(
            "Personal memories not tied to a specific Bot cannot be restricted to one Bot.",
          );
        }
        if (
          patch.pinned === true &&
          (current.sourceRef !== null || current.sourceId !== null)
        ) {
          throw new MemoryRefusedError(
            "App-sourced memories cannot be pinned as standing rules.",
          );
        }
      }
      const [row] = await database
        .update(personalMemories)
        .set({
          ...patch,
          ...(patch.content ? { reviewState: "edited" as const } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(personalMemories.id, id),
            eq(personalMemories.ownerUserId, ownerUserId),
            eq(personalMemories.isActive, true),
            isNull(personalMemories.deletedAt),
          ),
        )
        .returning();
      if (!row) throw new MemoryNotFoundError();
      return row;
    },
    async remove(ownerUserId: string, id: string) {
      // Imported tombstones prevent the next sync from resurrecting a deleted fact.
      const [row] = await database
        .update(personalMemories)
        .set({
          deletedAt: new Date(),
          enabled: false,
          content: "",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(personalMemories.id, id),
            eq(personalMemories.ownerUserId, ownerUserId),
            isNull(personalMemories.deletedAt),
          ),
        )
        .returning({ id: personalMemories.id });
      if (!row) throw new MemoryNotFoundError();
    },
    async mirrorPending() {
      return 0;
    },
    async retrieve(
      ownerUserId: string,
      eligibleSourceIds: string[],
      search = "",
      formed?: MemoryFormedScope,
    ): Promise<MemoryRecord[]> {
      return eligibleRows(
        ownerUserId,
        eligibleSourceIds,
        formed,
        search.trim(),
      );
    },
  };
}
