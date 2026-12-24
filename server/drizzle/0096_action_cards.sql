CREATE TABLE "action_cards" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"channel_id" text,
	"source_kind" text NOT NULL,
	"source_ref" text,
	"ref" text NOT NULL,
	"topic" text,
	"stage" jsonb,
	"status" text NOT NULL,
	"stop_reason" text NOT NULL,
	"kind" text NOT NULL,
	"icons" jsonb,
	"headline" text NOT NULL,
	"summary" text NOT NULL,
	"recommendation" text,
	"verification" jsonb,
	"rows" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"preview" jsonb,
	"cta_label" text NOT NULL,
	"safety_floor" text,
	"recipient_label" text,
	"resolution" jsonb,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "action_cards_source_kind_check" CHECK ("action_cards"."source_kind" IN ('tool', 'routine', 'approval', 'failed_run', 'trigger')),
	CONSTRAINT "action_cards_status_check" CHECK ("action_cards"."status" IN ('working', 'needs_you', 'ready', 'failed', 'done')),
	CONSTRAINT "action_cards_stop_reason_check" CHECK ("action_cards"."stop_reason" IN ('decision', 'review', 'blocked', 'stalled', 'failed', 'done')),
	CONSTRAINT "action_cards_kind_check" CHECK ("action_cards"."kind" IN ('draft', 'steps', 'choice', 'artifact', 'error'))
);
--> statement-breakpoint
ALTER TABLE "action_cards" ADD CONSTRAINT "action_cards_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "action_cards" ADD CONSTRAINT "action_cards_bot_id_agents_id_fk" FOREIGN KEY ("bot_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "action_cards_owner_status_updated_idx" ON "action_cards" USING btree ("owner_user_id","status","updated_at" DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX "action_cards_owner_source_unique_idx" ON "action_cards" USING btree ("owner_user_id","source_kind","source_ref") WHERE "action_cards"."source_ref" IS NOT NULL;
