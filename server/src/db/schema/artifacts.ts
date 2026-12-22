import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { agents, channels, users } from "./core";
import { jsonb } from "./json";

export type ArtifactKind = "widget" | "doc" | "sheet";
export type ArtifactVisibility = "private" | "workspace";

export type ArtifactRuntimeError = {
  message: string;
  line: number | null;
  col: number | null;
  source: string | null;
  stack?: string | null;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
};

/** Single-serialized JSONB string array (matches `./json.ts` so Bun's SQL driver never double-serializes). */
const jsonbStringArray = customType<{
  data: string[];
  driverData: unknown;
}>({
  dataType: () => "jsonb",
  toDriver: (value) => value,
});

/** Single-serialized JSONB error list (matches `./json.ts`). */
const jsonbErrorArray = customType<{
  data: ArtifactRuntimeError[];
  driverData: unknown;
}>({
  dataType: () => "jsonb",
  toDriver: (value) => value,
});

const createdAt = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const workspaceArtifacts = pgTable(
  "workspace_artifacts",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().default("default"),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    originChannelId: text("origin_channel_id").references(() => channels.id, {
      onDelete: "set null",
    }),
    originBotId: text("origin_bot_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    kind: text("kind").$type<ArtifactKind>().notNull(),
    title: text("title").notNull(),
    icon: text("icon"),
    visibility: text("visibility")
      .$type<ArtifactVisibility>()
      .notNull()
      .default("private"),
    latestVersion: integer("latest_version").notNull().default(1),
    stateJsonb: jsonb("state_jsonb").notNull().default({}),
    stateRevision: bigint("state_revision", { mode: "number" })
      .notNull()
      .default(0),
    lastBatchIds: jsonbStringArray("last_batch_ids").notNull().default([]),
    errorsJsonb: jsonbErrorArray("errors_jsonb").notNull().default([]),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("workspace_artifacts_org_owner_idx").on(
      table.organizationId,
      table.ownerUserId,
      table.updatedAt.desc(),
    ),
    index("workspace_artifacts_org_visibility_idx").on(
      table.organizationId,
      table.visibility,
      table.updatedAt.desc(),
    ),
    check(
      "workspace_artifacts_kind_check",
      sql`${table.kind} IN ('widget', 'doc', 'sheet')`,
    ),
    check(
      "workspace_artifacts_visibility_check",
      sql`${table.visibility} IN ('private', 'workspace')`,
    ),
  ],
);

export const artifactVersions = pgTable(
  "artifact_versions",
  {
    artifactId: text("artifact_id")
      .notNull()
      .references(() => workspaceArtifacts.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    sourceText: text("source_text").notNull(),
    createdBy: text("created_by"),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.artifactId, table.version] })],
);

export const channelArtifactPins = pgTable(
  "channel_artifact_pins",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    artifactId: text("artifact_id")
      .notNull()
      .references(() => workspaceArtifacts.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    pinnedAt: timestamp("pinned_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.channelId, table.artifactId] })],
);

export const artifactCollections = pgTable(
  "artifact_collections",
  {
    id: text("id").primaryKey(),
    artifactId: text("artifact_id")
      .notNull()
      .references(() => workspaceArtifacts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    label: text("label").notNull(),
    schemaJson: jsonb("schema_json").notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("artifact_collections_artifact_id_name_unique").on(
      table.artifactId,
      table.name,
    ),
  ],
);

export const artifactRecords = pgTable(
  "artifact_records",
  {
    id: text("id").notNull(),
    artifactId: text("artifact_id")
      .notNull()
      .references(() => workspaceArtifacts.id, { onDelete: "cascade" }),
    collectionName: text("collection_name").notNull(),
    dataJsonb: jsonb("data_jsonb").notNull().default({}),
    revision: bigint("revision", { mode: "number" }).notNull().default(1),
    createdBy: text("created_by"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({
      columns: [table.artifactId, table.collectionName, table.id],
      name: "artifact_records_pk",
    }),
    foreignKey({
      columns: [table.artifactId, table.collectionName],
      foreignColumns: [
        artifactCollections.artifactId,
        artifactCollections.name,
      ],
      name: "artifact_records_collection_fk",
    }).onDelete("cascade"),
    index("artifact_records_lookup_idx").on(
      table.artifactId,
      table.collectionName,
      table.updatedAt.desc(),
    ),
    index("artifact_records_data_gin_idx").using(
      "gin",
      sql`${table.dataJsonb} jsonb_path_ops`,
    ),
  ],
);
