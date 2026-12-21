CREATE TABLE "channel_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"actor_user_id" text,
	"worker_id" text NOT NULL,
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "channel_runs_status_check" CHECK ("channel_runs"."status" IN ('running', 'waiting_input', 'completed', 'stopped', 'failed'))
);
--> statement-breakpoint
CREATE INDEX "channel_runs_thread_started_idx" ON "channel_runs" USING btree ("thread_id","started_at" DESC NULLS LAST);
--> statement-breakpoint
CREATE UNIQUE INDEX "channel_runs_active_thread_idx" ON "channel_runs" USING btree ("thread_id") WHERE "channel_runs"."status" = 'running';
--> statement-breakpoint
CREATE TABLE "channel_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"run_id" uuid,
	"seq" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
	"role" text NOT NULL,
	"parts" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_messages_role_check" CHECK ("channel_messages"."role" IN ('user', 'assistant', 'system'))
);
--> statement-breakpoint
ALTER TABLE "channel_messages" ADD CONSTRAINT "channel_messages_run_id_channel_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."channel_runs"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "channel_messages_thread_seq_idx" ON "channel_messages" USING btree ("thread_id","seq");
