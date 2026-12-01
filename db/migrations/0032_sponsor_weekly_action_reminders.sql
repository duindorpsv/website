CREATE TABLE "cms_sponsor_weekly_reminder_runs" (
	"week_start" date PRIMARY KEY NOT NULL,
	"scanned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sponsor_weekly_run_monday_check" CHECK (extract(isodow from "cms_sponsor_weekly_reminder_runs"."week_start")=1)
);
--> statement-breakpoint
ALTER TABLE "cms_sponsor_weekly_reminder_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_sponsor_weekly_reminder_schedule" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"activated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sponsor_weekly_schedule_singleton_check" CHECK ("cms_sponsor_weekly_reminder_schedule"."id"=true)
);
--> statement-breakpoint
ALTER TABLE "cms_sponsor_weekly_reminder_schedule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_sponsor_weekly_reminders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"week_start" date NOT NULL,
	"actions" jsonb NOT NULL,
	"snapshot_bytes" text,
	"snapshot_hash" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"first_attempt_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"last_error" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sponsor_weekly_monday_check" CHECK (extract(isodow from "cms_sponsor_weekly_reminders"."week_start")=1),
	CONSTRAINT "sponsor_weekly_actions_check" CHECK (jsonb_typeof("cms_sponsor_weekly_reminders"."actions")='array' and jsonb_array_length("cms_sponsor_weekly_reminders"."actions")>0),
	CONSTRAINT "sponsor_weekly_status_check" CHECK ("cms_sponsor_weekly_reminders"."status" in ('queued','accepted','failed','cancelled')),
	CONSTRAINT "sponsor_weekly_snapshot_check" CHECK (("cms_sponsor_weekly_reminders"."first_attempt_at" is null and "cms_sponsor_weekly_reminders"."snapshot_bytes" is null and "cms_sponsor_weekly_reminders"."snapshot_hash" is null) or ("cms_sponsor_weekly_reminders"."first_attempt_at" is not null and "cms_sponsor_weekly_reminders"."snapshot_bytes" is not null and "cms_sponsor_weekly_reminders"."snapshot_hash" is not null and "cms_sponsor_weekly_reminders"."snapshot_hash" ~ '^[a-f0-9]{64}$')),
	CONSTRAINT "sponsor_weekly_accepted_check" CHECK (("cms_sponsor_weekly_reminders"."status"='accepted')=("cms_sponsor_weekly_reminders"."accepted_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "cms_sponsor_weekly_reminders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cms_sponsor_weekly_reminders" ADD CONSTRAINT "cms_sponsor_weekly_reminders_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sponsor_weekly_user_week_idx" ON "cms_sponsor_weekly_reminders" USING btree ("user_id","week_start");
--> statement-breakpoint
CREATE FUNCTION cms_preserve_sponsor_weekly_reminder() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Wekelijkse sponsorherinneringen blijven bewaard'; END IF;
 IF (NEW.id,NEW.user_id,NEW.week_start,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.user_id,OLD.week_start,OLD.created_at)
  OR OLD.status IN ('accepted','cancelled') AND NEW IS DISTINCT FROM OLD
  OR OLD.first_attempt_at IS NOT NULL AND
   (NEW.actions,NEW.snapshot_bytes,NEW.snapshot_hash,NEW.first_attempt_at) IS DISTINCT FROM
   (OLD.actions,OLD.snapshot_bytes,OLD.snapshot_hash,OLD.first_attempt_at)
  OR OLD.first_attempt_at IS NULL AND NEW.first_attempt_at IS NULL AND
   (NEW.actions,NEW.snapshot_bytes,NEW.snapshot_hash) IS DISTINCT FROM (OLD.actions,OLD.snapshot_bytes,OLD.snapshot_hash)
 THEN RAISE EXCEPTION 'De vastgelegde wekelijkse sponsorherinnering is onveranderlijk'; END IF;
 RETURN NEW;
END $body$;
CREATE TRIGGER sponsor_weekly_reminder_immutable BEFORE UPDATE OR DELETE ON cms_sponsor_weekly_reminders FOR EACH ROW EXECUTE FUNCTION cms_preserve_sponsor_weekly_reminder();
--> statement-breakpoint
REVOKE ALL ON FUNCTION cms_preserve_sponsor_weekly_reminder() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON cms_sponsor_weekly_reminders FROM PUBLIC,anon,authenticated,service_role;
DO $body$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='duindorp_app') THEN
  GRANT SELECT,INSERT,UPDATE ON cms_sponsor_weekly_reminders TO duindorp_app;
  REVOKE DELETE,TRUNCATE ON cms_sponsor_weekly_reminders FROM duindorp_app;
  CREATE POLICY duindorp_backend ON cms_sponsor_weekly_reminders TO duindorp_app USING(true) WITH CHECK(true);
 END IF;
END $body$;

--> statement-breakpoint
INSERT INTO cms_sponsor_weekly_reminder_schedule(id,activated_at) VALUES(true,now());
CREATE FUNCTION cms_preserve_sponsor_weekly_reminder_schedule() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN RAISE EXCEPTION 'De activatie van het wekelijkse herinneringsschema is onveranderlijk'; END $body$;
CREATE TRIGGER sponsor_weekly_schedule_immutable BEFORE INSERT OR UPDATE OR DELETE ON cms_sponsor_weekly_reminder_schedule FOR EACH ROW EXECUTE FUNCTION cms_preserve_sponsor_weekly_reminder_schedule();
REVOKE ALL ON FUNCTION cms_preserve_sponsor_weekly_reminder_schedule() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON cms_sponsor_weekly_reminder_schedule FROM PUBLIC,anon,authenticated,service_role;
DO $body$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='duindorp_app') THEN
  GRANT SELECT ON cms_sponsor_weekly_reminder_schedule TO duindorp_app;
  REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON cms_sponsor_weekly_reminder_schedule FROM duindorp_app;
  CREATE POLICY duindorp_backend ON cms_sponsor_weekly_reminder_schedule TO duindorp_app USING(true) WITH CHECK(true);
 END IF;
END $body$;

--> statement-breakpoint
CREATE FUNCTION cms_preserve_sponsor_weekly_reminder_run() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN RAISE EXCEPTION 'Een afgeronde wekelijkse herinneringsscan is onveranderlijk'; END $body$;
CREATE TRIGGER sponsor_weekly_run_immutable BEFORE UPDATE OR DELETE ON cms_sponsor_weekly_reminder_runs FOR EACH ROW EXECUTE FUNCTION cms_preserve_sponsor_weekly_reminder_run();
REVOKE ALL ON FUNCTION cms_preserve_sponsor_weekly_reminder_run() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON cms_sponsor_weekly_reminder_runs FROM PUBLIC,anon,authenticated,service_role;
DO $body$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='duindorp_app') THEN
  GRANT SELECT,INSERT ON cms_sponsor_weekly_reminder_runs TO duindorp_app;
  REVOKE UPDATE,DELETE,TRUNCATE ON cms_sponsor_weekly_reminder_runs FROM duindorp_app;
  CREATE POLICY duindorp_backend ON cms_sponsor_weekly_reminder_runs TO duindorp_app USING(true) WITH CHECK(true);
 END IF;
END $body$;
