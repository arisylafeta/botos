CREATE TABLE IF NOT EXISTS "bot_todos" (
	"user_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"todos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_todos_pkey" PRIMARY KEY("user_id", "bot_id")
);
--> statement-breakpoint
ALTER TABLE "bot_todos" DROP CONSTRAINT IF EXISTS "bot_todos_bot_id_agents_id_fk";
--> statement-breakpoint
ALTER TABLE "bot_todos" ADD CONSTRAINT "bot_todos_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "bot_todos" DROP CONSTRAINT IF EXISTS "bot_todos_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "bot_todos" ADD CONSTRAINT "bot_todos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_todos_user_bot_idx" ON "bot_todos" USING btree ("user_id","bot_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "bot_goals" (
	"id" text PRIMARY KEY NOT NULL,
	"bot_id" text NOT NULL,
	"org_id" text DEFAULT 'default' NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"turns_used" integer DEFAULT 0 NOT NULL,
	"max_turns" integer DEFAULT 15 NOT NULL,
	"last_verdict" text,
	"last_reason" text DEFAULT '' NOT NULL,
	"paused_reason" text,
	"contract" jsonb DEFAULT '{"outcome":"","verification":"","constraints":"","boundaries":"","stop_when":""}'::jsonb NOT NULL,
	"subgoals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gate" jsonb,
	"wait_barrier" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bot_goals_status_check" CHECK ("bot_goals"."status" IN ('active', 'paused', 'done', 'cleared')),
	CONSTRAINT "bot_goals_last_verdict_check" CHECK ("bot_goals"."last_verdict" IS NULL OR "bot_goals"."last_verdict" IN ('continue', 'done', 'blocked', 'wait')),
	CONSTRAINT "bot_goals_turns_check" CHECK ("bot_goals"."turns_used" >= 0 AND "bot_goals"."max_turns" >= 1 AND "bot_goals"."max_turns" <= 100)
);
--> statement-breakpoint
ALTER TABLE "bot_goals" DROP CONSTRAINT IF EXISTS "bot_goals_bot_id_agents_id_fk";
--> statement-breakpoint
ALTER TABLE "bot_goals" ADD CONSTRAINT "bot_goals_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "bot_goals" DROP CONSTRAINT IF EXISTS "bot_goals_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "bot_goals" ADD CONSTRAINT "bot_goals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bot_goals_user_bot_updated_idx" ON "bot_goals" USING btree ("user_id","bot_id","updated_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "bot_goals_one_open_per_user_bot_idx" ON "bot_goals" USING btree ("user_id","bot_id") WHERE "status" <> 'cleared';
