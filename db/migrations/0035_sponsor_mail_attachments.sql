CREATE TABLE "cms_sponsor_mail_attachments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"sponsor_id" text,
	"template_id" text,
	"storage_key" text NOT NULL,
	"file_hash" text NOT NULL,
	"bytes" bigint NOT NULL,
	"mime" text NOT NULL,
	"name" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "cms_sponsor_mail_attachments_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "sponsor_mail_attachment_scope_check" CHECK (("cms_sponsor_mail_attachments"."sponsor_id" is null) <> ("cms_sponsor_mail_attachments"."template_id" is null)),
	CONSTRAINT "sponsor_mail_attachment_hash_check" CHECK ("cms_sponsor_mail_attachments"."file_hash" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "sponsor_mail_attachment_bytes_check" CHECK ("cms_sponsor_mail_attachments"."bytes" between 1 and 5242880),
	CONSTRAINT "sponsor_mail_attachment_type_check" CHECK ("cms_sponsor_mail_attachments"."mime" in ('application/pdf','image/png','image/jpeg','image/webp'))
);
--> statement-breakpoint
ALTER TABLE "cms_sponsor_mail_attachments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cms_sponsor_agreement_deliveries" ADD COLUMN "extra_attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "cms_sponsor_concepts" ADD COLUMN "extra_attachments" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "cms_sponsor_mail_attachments" ADD CONSTRAINT "cms_sponsor_mail_attachments_sponsor_id_cms_sponsor_companies_id_fk" FOREIGN KEY ("sponsor_id") REFERENCES "public"."cms_sponsor_companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_sponsor_mail_attachments" ADD CONSTRAINT "cms_sponsor_mail_attachments_created_by_auth_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sponsor_mail_attachment_company_idx" ON "cms_sponsor_mail_attachments" USING btree ("sponsor_id");--> statement-breakpoint
CREATE INDEX "sponsor_mail_attachment_template_idx" ON "cms_sponsor_mail_attachments" USING btree ("template_id");
--> statement-breakpoint
-- Existing delivery immutability triggers automatically protect the new column.
-- Upload metadata and bytes stay stable even after a default/selection is removed.
CREATE FUNCTION cms_preserve_sponsor_mail_attachment() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Gearchiveerde mailbijlagen blijven behouden'; END IF;
 IF (to_jsonb(NEW)-'removed_at') IS DISTINCT FROM (to_jsonb(OLD)-'removed_at')
  OR OLD.removed_at IS NOT NULL AND NEW.removed_at IS DISTINCT FROM OLD.removed_at
 THEN RAISE EXCEPTION 'De vaste bijlagegegevens zijn onveranderlijk'; END IF;
 RETURN NEW;
END $body$;
CREATE TRIGGER sponsor_mail_attachment_immutable BEFORE UPDATE OR DELETE ON cms_sponsor_mail_attachments FOR EACH ROW EXECUTE FUNCTION cms_preserve_sponsor_mail_attachment();
REVOKE ALL ON FUNCTION cms_preserve_sponsor_mail_attachment() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON cms_sponsor_mail_attachments FROM PUBLIC,anon,authenticated,service_role;
--> statement-breakpoint
CREATE FUNCTION cms_validate_sponsor_mail_attachment_snapshot() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
DECLARE item jsonb; attachment cms_sponsor_mail_attachments%ROWTYPE; total bigint:=0; ids text[]:=ARRAY[]::text[];
BEGIN
 IF jsonb_typeof(NEW.extra_attachments)<>'array' OR jsonb_array_length(NEW.extra_attachments)>5 THEN RAISE EXCEPTION 'Ongeldige mailbijlagen'; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(NEW.extra_attachments) LOOP
  SELECT * INTO attachment FROM cms_sponsor_mail_attachments WHERE id=(item->>'id')::uuid;
  IF NOT FOUND OR attachment.removed_at IS NOT NULL
   OR attachment.sponsor_id IS NOT NULL AND attachment.sponsor_id<>NEW.sponsor_id
   OR item IS DISTINCT FROM jsonb_build_object('id',attachment.id,'name',attachment.name,'mime',attachment.mime,'bytes',attachment.bytes,'fileHash',attachment.file_hash)
   OR attachment.id::text=ANY(ids)
  THEN RAISE EXCEPTION 'De mailbijlage hoort niet bij deze vaste verzending'; END IF;
  ids:=array_append(ids,attachment.id::text); total:=total+attachment.bytes;
 END LOOP;
 IF total>10485760 THEN RAISE EXCEPTION 'De extra mailbijlagen zijn samen te groot'; END IF;
 RETURN NEW;
END $body$;
CREATE TRIGGER sponsor_concept_attachment_snapshot BEFORE INSERT ON cms_sponsor_concepts FOR EACH ROW EXECUTE FUNCTION cms_validate_sponsor_mail_attachment_snapshot();
CREATE TRIGGER sponsor_agreement_attachment_snapshot BEFORE INSERT ON cms_sponsor_agreement_deliveries FOR EACH ROW EXECUTE FUNCTION cms_validate_sponsor_mail_attachment_snapshot();
REVOKE ALL ON FUNCTION cms_validate_sponsor_mail_attachment_snapshot() FROM PUBLIC,anon,authenticated,service_role;
--> statement-breakpoint
DO $backend$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='duindorp_app') THEN
  GRANT SELECT,INSERT ON cms_sponsor_mail_attachments TO duindorp_app;
  REVOKE UPDATE,DELETE,TRUNCATE ON cms_sponsor_mail_attachments FROM duindorp_app;
  GRANT UPDATE(removed_at) ON cms_sponsor_mail_attachments TO duindorp_app;
  CREATE POLICY duindorp_backend ON cms_sponsor_mail_attachments TO duindorp_app USING(true) WITH CHECK(true);
 END IF;
END $backend$;
--> statement-breakpoint
-- A rolled-back web release may request a retry using its old task kind. Route
-- that request away from workers which cannot preserve supplementary files.
CREATE FUNCTION cms_route_sponsor_attachment_mail_job() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 IF NEW.kind='sponsor-concept-mail' AND EXISTS(
  SELECT 1 FROM cms_sponsor_concepts c WHERE c.id=NEW.payload->>'deliveryId' AND jsonb_array_length(c.extra_attachments)>0
 ) THEN NEW.kind:='sponsor-concept-mail-attachments-v1';
 ELSIF NEW.kind='sponsor-agreement-delivery-mail' AND EXISTS(
  SELECT 1 FROM cms_sponsor_agreement_deliveries d WHERE d.id=NEW.payload->>'deliveryId' AND jsonb_array_length(d.extra_attachments)>0
 ) THEN NEW.kind:='sponsor-agreement-delivery-mail-attachments-v1';
 END IF;
 RETURN NEW;
END $body$;
CREATE TRIGGER sponsor_attachment_mail_job_route BEFORE INSERT ON cms_jobs FOR EACH ROW EXECUTE FUNCTION cms_route_sponsor_attachment_mail_job();
REVOKE ALL ON FUNCTION cms_route_sponsor_attachment_mail_job() FROM PUBLIC,anon,authenticated,service_role;
