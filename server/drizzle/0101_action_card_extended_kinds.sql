ALTER TABLE "action_cards" DROP CONSTRAINT IF EXISTS "action_cards_kind_check";--> statement-breakpoint
ALTER TABLE "action_cards" ADD CONSTRAINT "action_cards_kind_check"
  CHECK ("action_cards"."kind" IN ('draft', 'steps', 'choice', 'artifact', 'error', 'approval', 'decision', 'questions', 'briefing', 'merge', 'media', 'browser_control'));
