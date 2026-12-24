CREATE TABLE IF NOT EXISTS "bot_todos" (
	"bot_id" text PRIMARY KEY NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"user_id" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bot_todos" ADD CONSTRAINT "bot_todos_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "bot_todos" ADD CONSTRAINT "bot_todos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_todos_user_updated_idx" ON "bot_todos" USING btree ("user_id","updated_at" DESC);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bot_goals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bot_id" text NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"turns_used" integer DEFAULT 0 NOT NULL,
	"max_turns" integer DEFAULT 15 NOT NULL,
	"contract" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"subgoals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"paused_reason" text,
	"last_verdict" text,
	"last_reason" text,
	"wait_barrier" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_goals_status_check" CHECK ("bot_goals"."status" IN ('active', 'paused', 'done', 'cleared')),
	CONSTRAINT "bot_goals_last_verdict_check" CHECK ("bot_goals"."last_verdict" IS NULL OR "bot_goals"."last_verdict" IN ('continue', 'done', 'blocked', 'wait'))
);
--> statement-breakpoint
ALTER TABLE "bot_goals" ADD CONSTRAINT "bot_goals_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "bot_goals" ADD CONSTRAINT "bot_goals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_goals_user_bot_updated_idx" ON "bot_goals" USING btree ("user_id","bot_id","updated_at" DESC);
