CREATE TABLE "cms_invoice_payment_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source_kind" text NOT NULL,
	"source_id" text NOT NULL,
	"financial_hash" text NOT NULL,
	"created_by" text NOT NULL,
	"capability" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "invoice_payment_link_source_check" CHECK ("cms_invoice_payment_links"."source_kind" in ('sponsors','donors') and length("cms_invoice_payment_links"."source_id") between 1 and 160),
	CONSTRAINT "invoice_payment_link_hash_check" CHECK ("cms_invoice_payment_links"."financial_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "invoice_payment_link_capability_check" CHECK ("cms_invoice_payment_links"."capability" ~ '^[A-Za-z0-9_-]{43}$')
);
--> statement-breakpoint
ALTER TABLE "cms_invoice_payment_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cms_invoice_payment_links" ADD CONSTRAINT "cms_invoice_payment_links_source_id_cms_sponsor_records_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."cms_sponsor_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_invoice_payment_links" ADD CONSTRAINT "cms_invoice_payment_links_created_by_auth_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_payment_link_source_issuer_idx" ON "cms_invoice_payment_links" USING btree ("source_kind","source_id","financial_hash","created_by") WHERE "cms_invoice_payment_links"."revoked_at" is null;
--> statement-breakpoint
CREATE FUNCTION cms_preserve_invoice_payment_link() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Factuurbetaallinks blijven bewaard'; END IF;
 IF (to_jsonb(NEW)-'revoked_at') IS DISTINCT FROM (to_jsonb(OLD)-'revoked_at')
  OR OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
 THEN RAISE EXCEPTION 'De vastgelegde factuurbetaallink is onveranderlijk'; END IF;
 RETURN NEW;
END $body$;
CREATE TRIGGER invoice_payment_link_immutable BEFORE UPDATE OR DELETE ON cms_invoice_payment_links FOR EACH ROW EXECUTE FUNCTION cms_preserve_invoice_payment_link();
--> statement-breakpoint
REVOKE ALL ON FUNCTION cms_preserve_invoice_payment_link() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON cms_invoice_payment_links FROM PUBLIC,anon,authenticated,service_role;
DO $body$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='duindorp_app') THEN
  GRANT SELECT,INSERT,UPDATE ON cms_invoice_payment_links TO duindorp_app;
  REVOKE DELETE,TRUNCATE ON cms_invoice_payment_links FROM duindorp_app;
  CREATE POLICY duindorp_backend ON cms_invoice_payment_links TO duindorp_app USING(true) WITH CHECK(true);
 END IF;
END $body$;
