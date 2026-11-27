CREATE TABLE "cms_invoice_mail_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"operation_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"source_kind" text NOT NULL,
	"source_id" text NOT NULL,
	"snapshot_bytes" text NOT NULL,
	"snapshot_hash" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"first_attempt_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cms_invoice_mail_deliveries_operation_id_unique" UNIQUE("operation_id")
);
--> statement-breakpoint
ALTER TABLE "cms_invoice_mail_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cms_invoice_mail_deliveries" ADD CONSTRAINT "cms_invoice_mail_deliveries_actor_id_auth_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invoice_mail_source_idx" ON "cms_invoice_mail_deliveries" USING btree ("source_kind","source_id","created_at");--> statement-breakpoint
ALTER TABLE cms_invoice_mail_deliveries
 ADD CONSTRAINT invoice_mail_source CHECK(source_kind IN ('sponsors','donors') AND length(source_id) BETWEEN 1 AND 160),
 ADD CONSTRAINT invoice_mail_status CHECK(status IN ('queued','accepted','failed','cancelled')),
 ADD CONSTRAINT invoice_mail_hash CHECK(snapshot_hash ~ '^[a-f0-9]{64}$' AND length(snapshot_bytes) BETWEEN 1 AND 10000000),
 ADD CONSTRAINT invoice_mail_acceptance CHECK((status='accepted')=(accepted_at IS NOT NULL)),
 ADD CONSTRAINT invoice_mail_source_fk FOREIGN KEY(source_id) REFERENCES cms_sponsor_records(id);
--> statement-breakpoint
CREATE FUNCTION cms_preserve_invoice_mail() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Factuurverzendingen blijven bewaard'; END IF;
 IF (to_jsonb(NEW)-ARRAY['status','first_attempt_at','accepted_at','error']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','first_attempt_at','accepted_at','error'])
  OR OLD.first_attempt_at IS NOT NULL AND NEW.first_attempt_at IS DISTINCT FROM OLD.first_attempt_at
  OR OLD.status IN ('accepted','cancelled') AND NEW IS DISTINCT FROM OLD
 THEN RAISE EXCEPTION 'De vastgelegde factuurverzending is onveranderlijk'; END IF;
 RETURN NEW;
END $body$;
CREATE TRIGGER invoice_mail_immutable BEFORE UPDATE OR DELETE ON cms_invoice_mail_deliveries FOR EACH ROW EXECUTE FUNCTION cms_preserve_invoice_mail();
--> statement-breakpoint
REVOKE ALL ON FUNCTION cms_preserve_invoice_mail() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON cms_invoice_mail_deliveries FROM PUBLIC,anon,authenticated,service_role;
DO $body$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='duindorp_app') THEN
  GRANT SELECT,INSERT,UPDATE ON cms_invoice_mail_deliveries TO duindorp_app;
  CREATE POLICY duindorp_backend ON cms_invoice_mail_deliveries TO duindorp_app USING(true) WITH CHECK(true);
 END IF;
END $body$;
