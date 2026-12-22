CREATE TABLE "workspace_artifacts" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text DEFAULT 'default' NOT NULL,
	"owner_user_id" text NOT NULL,
	"origin_channel_id" text,
	"origin_bot_id" text,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"icon" text,
	"visibility" text DEFAULT 'private' NOT NULL,
	"latest_version" integer DEFAULT 1 NOT NULL,
	"state_jsonb" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state_revision" bigint DEFAULT 0 NOT NULL,
	"last_batch_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"errors_jsonb" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_artifacts_kind_check" CHECK ("workspace_artifacts"."kind" IN ('widget', 'doc', 'sheet')),
	CONSTRAINT "workspace_artifacts_visibility_check" CHECK ("workspace_artifacts"."visibility" IN ('private', 'workspace'))
);
--> statement-breakpoint
ALTER TABLE "workspace_artifacts" ADD CONSTRAINT "workspace_artifacts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_artifacts" ADD CONSTRAINT "workspace_artifacts_origin_channel_id_channels_id_fk" FOREIGN KEY ("origin_channel_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "workspace_artifacts" ADD CONSTRAINT "workspace_artifacts_origin_bot_id_agents_id_fk" FOREIGN KEY ("origin_bot_id") REFERENCES "public"."agents"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "workspace_artifacts_org_owner_idx" ON "workspace_artifacts" USING btree ("organization_id","owner_user_id","updated_at" DESC);
--> statement-breakpoint
CREATE INDEX "workspace_artifacts_org_visibility_idx" ON "workspace_artifacts" USING btree ("organization_id","visibility","updated_at" DESC);
--> statement-breakpoint
CREATE TABLE "artifact_versions" (
	"artifact_id" text NOT NULL,
	"version" integer NOT NULL,
	"source_text" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifact_versions_artifact_id_version_pk" PRIMARY KEY("artifact_id","version")
);
--> statement-breakpoint
ALTER TABLE "artifact_versions" ADD CONSTRAINT "artifact_versions_artifact_id_workspace_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."workspace_artifacts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "channel_artifact_pins" (
	"channel_id" text NOT NULL,
	"artifact_id" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"pinned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_artifact_pins_channel_id_artifact_id_pk" PRIMARY KEY("channel_id","artifact_id")
);
--> statement-breakpoint
ALTER TABLE "channel_artifact_pins" ADD CONSTRAINT "channel_artifact_pins_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "channel_artifact_pins" ADD CONSTRAINT "channel_artifact_pins_artifact_id_workspace_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."workspace_artifacts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "artifact_collections" (
	"id" text PRIMARY KEY NOT NULL,
	"artifact_id" text NOT NULL,
	"name" text NOT NULL,
	"label" text NOT NULL,
	"schema_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifact_collections_artifact_id_name_unique" UNIQUE("artifact_id","name")
);
--> statement-breakpoint
ALTER TABLE "artifact_collections" ADD CONSTRAINT "artifact_collections_artifact_id_workspace_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."workspace_artifacts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "artifact_records" (
	"id" text NOT NULL,
	"artifact_id" text NOT NULL,
	"collection_name" text NOT NULL,
	"data_jsonb" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"revision" bigint DEFAULT 1 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artifact_records_pk" PRIMARY KEY("artifact_id","collection_name","id")
);
--> statement-breakpoint
ALTER TABLE "artifact_records" ADD CONSTRAINT "artifact_records_artifact_id_workspace_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."workspace_artifacts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "artifact_records" ADD CONSTRAINT "artifact_records_collection_fk" FOREIGN KEY ("artifact_id","collection_name") REFERENCES "public"."artifact_collections"("artifact_id","name") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "artifact_records_lookup_idx" ON "artifact_records" USING btree ("artifact_id","collection_name","updated_at" DESC);
--> statement-breakpoint
CREATE INDEX "artifact_records_data_gin_idx" ON "artifact_records" USING gin ("data_jsonb" jsonb_path_ops);
