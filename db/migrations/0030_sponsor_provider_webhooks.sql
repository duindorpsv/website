CREATE TABLE "cms_resend_events" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_id" uuid NOT NULL,
	"operation_hash" text,
	"kind" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resend_event_id_check" CHECK (length("cms_resend_events"."id") between 1 and 200),
	CONSTRAINT "resend_event_operation_check" CHECK ("cms_resend_events"."operation_hash" is null or "cms_resend_events"."operation_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "resend_event_kind_check" CHECK ("cms_resend_events"."kind" in ('email.sent','email.delivered','email.opened','email.clicked','email.delivery_delayed','email.bounced','email.complained','email.failed','email.suppressed'))
);
--> statement-breakpoint
ALTER TABLE "cms_resend_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cms_mollie_payment_attempts" ADD COLUMN "verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cms_mollie_payment_attempts" ADD COLUMN "provider_status" text;--> statement-breakpoint
CREATE INDEX "resend_event_provider_time_idx" ON "cms_resend_events" USING btree ("provider_id","occurred_at");--> statement-breakpoint
CREATE INDEX "resend_event_operation_time_idx" ON "cms_resend_events" USING btree ("operation_hash","occurred_at");--> statement-breakpoint
CREATE INDEX "resend_event_received_idx" ON "cms_resend_events" USING btree ("received_at");--> statement-breakpoint
ALTER TABLE "cms_mollie_payment_attempts" ADD CONSTRAINT "cms_mollie_payment_attempts_provider_status_check" CHECK ("cms_mollie_payment_attempts"."provider_status" is null or "cms_mollie_payment_attempts"."provider_status" in ('open','pending','authorized','paid','failed','canceled','expired'));
--> statement-breakpoint
REVOKE ALL ON cms_resend_events FROM PUBLIC,anon,authenticated,service_role;
DO $body$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='duindorp_app') THEN
  GRANT SELECT,INSERT ON cms_resend_events TO duindorp_app;
  REVOKE UPDATE,DELETE,TRUNCATE ON cms_resend_events FROM duindorp_app;
  CREATE POLICY duindorp_backend ON cms_resend_events TO duindorp_app USING(true) WITH CHECK(true);
 END IF;
END $body$;
