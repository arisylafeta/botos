ALTER TABLE "personal_memories" ADD COLUMN IF NOT EXISTS "scope" text DEFAULT 'bot_private' NOT NULL;
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN IF NOT EXISTS "kind" text DEFAULT 'semantic' NOT NULL;
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN IF NOT EXISTS "pinned" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN IF NOT EXISTS "superseded_by" text;
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
UPDATE "personal_memories" SET "formed_by" = 'import' WHERE "source_id" IS NOT NULL;
--> statement-breakpoint
UPDATE "personal_memories" SET "scope" = 'user_global' WHERE "formed_by" = 'person' AND "source_ref" IS NULL AND "source_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "personal_memories" DROP CONSTRAINT IF EXISTS "personal_memories_superseded_by_fk";
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD CONSTRAINT "personal_memories_superseded_by_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."personal_memories"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "personal_memories" DROP CONSTRAINT IF EXISTS "personal_memories_scope_check";
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD CONSTRAINT "personal_memories_scope_check" CHECK ("personal_memories"."scope" IN ('user_global', 'bot_private'));
--> statement-breakpoint
ALTER TABLE "personal_memories" DROP CONSTRAINT IF EXISTS "personal_memories_kind_check";
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD CONSTRAINT "personal_memories_kind_check" CHECK ("personal_memories"."kind" IN ('semantic', 'procedural', 'episodic'));
--> statement-breakpoint
ALTER TABLE "personal_memories" DROP CONSTRAINT IF EXISTS "personal_memories_global_no_source_check";
--> statement-breakpoint
ALTER TABLE "personal_memories" ADD CONSTRAINT "personal_memories_global_no_source_check" CHECK ("personal_memories"."scope" <> 'user_global' OR ("personal_memories"."source_ref" IS NULL AND "personal_memories"."source_id" IS NULL));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personal_memories_active_scope_idx" ON "personal_memories" USING btree ("owner_user_id","is_active","scope","pinned" DESC,"updated_at" DESC);
