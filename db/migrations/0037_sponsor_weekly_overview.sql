ALTER TABLE "cms_sponsor_weekly_reminders" DROP CONSTRAINT "sponsor_weekly_actions_check";--> statement-breakpoint
ALTER TABLE "cms_sponsor_weekly_reminders" ADD COLUMN "pending_proposals" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "cms_sponsor_weekly_reminders" ADD COLUMN "pending_payments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "cms_sponsor_weekly_reminders" ADD CONSTRAINT "sponsor_weekly_actions_check" CHECK (jsonb_typeof("cms_sponsor_weekly_reminders"."actions")='array' and jsonb_typeof("cms_sponsor_weekly_reminders"."pending_proposals")='array' and jsonb_typeof("cms_sponsor_weekly_reminders"."pending_payments")='array' and jsonb_array_length("cms_sponsor_weekly_reminders"."actions")+jsonb_array_length("cms_sponsor_weekly_reminders"."pending_proposals")+jsonb_array_length("cms_sponsor_weekly_reminders"."pending_payments")>0);
--> statement-breakpoint
-- Existing action-only snapshots remain valid; new overview sections freeze
-- in the same transaction before the first provider call.
CREATE OR REPLACE FUNCTION cms_preserve_sponsor_weekly_reminder() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Wekelijkse sponsorherinneringen blijven bewaard'; END IF;
 IF (NEW.id,NEW.user_id,NEW.week_start,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.user_id,OLD.week_start,OLD.created_at)
  OR OLD.status IN ('accepted','cancelled') AND NEW IS DISTINCT FROM OLD
  OR OLD.first_attempt_at IS NOT NULL AND
   (NEW.actions,NEW.pending_proposals,NEW.pending_payments,NEW.snapshot_bytes,NEW.snapshot_hash,NEW.first_attempt_at) IS DISTINCT FROM
   (OLD.actions,OLD.pending_proposals,OLD.pending_payments,OLD.snapshot_bytes,OLD.snapshot_hash,OLD.first_attempt_at)
  OR OLD.first_attempt_at IS NULL AND NEW.first_attempt_at IS NULL AND
   (NEW.actions,NEW.pending_proposals,NEW.pending_payments,NEW.snapshot_bytes,NEW.snapshot_hash) IS DISTINCT FROM
   (OLD.actions,OLD.pending_proposals,OLD.pending_payments,OLD.snapshot_bytes,OLD.snapshot_hash)
 THEN RAISE EXCEPTION 'De vastgelegde wekelijkse sponsorherinnering is onveranderlijk'; END IF;
 RETURN NEW;
END $body$;
