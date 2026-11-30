CREATE TABLE "cms_sponsor_signing_links" (
	"id" text PRIMARY KEY NOT NULL,
	"agreement_id" text NOT NULL,
	"sponsor_id" text NOT NULL,
	"document_hash" text NOT NULL,
	"document_version" integer NOT NULL,
	"recipient" text NOT NULL,
	"user_id" text,
	"source_kind" text NOT NULL,
	"delivery_id" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"token_hash" text NOT NULL,
	CONSTRAINT "cms_sponsor_signing_links_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "cms_sponsor_signing_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cms_sponsor_signatures" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "cms_sponsor_signing_challenges" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "cms_sponsor_signatures" ADD COLUMN "signing_link_id" text;--> statement-breakpoint
ALTER TABLE "cms_sponsor_signing_challenges" ADD COLUMN "signing_link_id" text;--> statement-breakpoint
ALTER TABLE "cms_sponsor_signing_links" ADD CONSTRAINT "cms_sponsor_signing_links_agreement_id_cms_sponsor_documents_agreement_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."cms_sponsor_documents"("agreement_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_sponsor_signing_links" ADD CONSTRAINT "cms_sponsor_signing_links_sponsor_id_cms_sponsor_companies_id_fk" FOREIGN KEY ("sponsor_id") REFERENCES "public"."cms_sponsor_companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_sponsor_signing_links" ADD CONSTRAINT "cms_sponsor_signing_links_user_id_auth_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_sponsor_signing_links" ADD CONSTRAINT "cms_sponsor_signing_links_created_by_auth_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sponsor_signing_link_delivery_idx" ON "cms_sponsor_signing_links" USING btree ("source_kind","delivery_id");--> statement-breakpoint
CREATE INDEX "sponsor_signing_link_agreement_idx" ON "cms_sponsor_signing_links" USING btree ("agreement_id");--> statement-breakpoint
CREATE INDEX "sponsor_signing_link_expiry_idx" ON "cms_sponsor_signing_links" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "cms_sponsor_signatures" ADD CONSTRAINT "cms_sponsor_signatures_signing_link_id_cms_sponsor_signing_links_id_fk" FOREIGN KEY ("signing_link_id") REFERENCES "public"."cms_sponsor_signing_links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_sponsor_signing_challenges" ADD CONSTRAINT "cms_sponsor_signing_challenges_signing_link_id_cms_sponsor_signing_links_id_fk" FOREIGN KEY ("signing_link_id") REFERENCES "public"."cms_sponsor_signing_links"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE cms_sponsor_signing_links
 ADD CONSTRAINT sponsor_signing_link_uuid CHECK(id ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'),
 ADD CONSTRAINT sponsor_signing_link_source CHECK(source_kind IN ('agreement-delivery','document-agreement') AND length(delivery_id)>0),
 ADD CONSTRAINT sponsor_signing_link_hashes CHECK(document_hash ~ '^[a-f0-9]{64}$' AND token_hash ~ '^[a-f0-9]{64}$'),
 ADD CONSTRAINT sponsor_signing_link_version CHECK(document_version>0),
 ADD CONSTRAINT sponsor_signing_link_recipient CHECK(recipient=lower(btrim(recipient)) AND length(recipient) BETWEEN 3 AND 254 AND recipient ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
 ADD CONSTRAINT sponsor_signing_link_expiry CHECK(expires_at>created_at),
 ADD CONSTRAINT sponsor_signing_link_document FOREIGN KEY(agreement_id,document_hash) REFERENCES cms_sponsor_documents(agreement_id,document_hash);
--> statement-breakpoint
ALTER TABLE cms_sponsor_signing_challenges ADD CONSTRAINT sponsor_challenge_identity CHECK(
 (user_id IS NOT NULL AND signing_link_id IS NULL) OR
 (user_id IS NULL AND signing_link_id IS NOT NULL AND party='sponsor')
);
CREATE UNIQUE INDEX sponsor_challenge_link_pending_idx ON cms_sponsor_signing_challenges(signing_link_id) WHERE status='pending' AND signing_link_id IS NOT NULL;
ALTER TABLE cms_sponsor_signatures ADD CONSTRAINT sponsor_signature_identity CHECK(
 (user_id IS NOT NULL AND signing_link_id IS NULL) OR
 (user_id IS NULL AND signing_link_id IS NOT NULL AND party='sponsor')
);
ALTER TABLE cms_sponsor_signatures DROP CONSTRAINT cms_sponsor_signatures_check;
ALTER TABLE cms_sponsor_signatures ADD CONSTRAINT sponsor_signature_proof CHECK((
 proof->>'verification'='email-otp' AND proof->>'userId'=coalesce(user_id,'sponsor-email-link:'||signing_link_id)
 AND proof->>'party'=party AND proof->>'documentHash'=document_hash AND proof->>'consent'='true'
) IS TRUE);
--> statement-breakpoint
CREATE FUNCTION cms_preserve_sponsor_signing_link() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Ondertekenlinks blijven bewaard als bewijs'; END IF;
 IF (to_jsonb(NEW)-ARRAY['revoked_at','consumed_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['revoked_at','consumed_at'])
  OR OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at
  OR OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at
 THEN RAISE EXCEPTION 'De vastgelegde ondertekenlink is onveranderlijk'; END IF;
 RETURN NEW;
END $body$;
CREATE TRIGGER sponsor_signing_link_immutable BEFORE UPDATE OR DELETE ON cms_sponsor_signing_links FOR EACH ROW EXECUTE FUNCTION cms_preserve_sponsor_signing_link();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION cms_validate_sponsor_signature() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
DECLARE challenge public.cms_sponsor_signing_challenges%ROWTYPE; link public.cms_sponsor_signing_links%ROWTYPE;
BEGIN
 SELECT * INTO challenge FROM public.cms_sponsor_signing_challenges c WHERE c.id=NEW.challenge_id;
 IF NOT FOUND OR challenge.status<>'consumed' OR challenge.party<>NEW.party
  OR challenge.agreement_id<>NEW.agreement_id OR challenge.document_hash<>NEW.document_hash OR challenge.mail_status<>'accepted'
  OR challenge.user_id IS DISTINCT FROM NEW.user_id OR challenge.signing_link_id IS DISTINCT FROM NEW.signing_link_id
 THEN RAISE EXCEPTION 'Een verbruikte eigen e-mailverificatie ontbreekt'; END IF;

 IF NEW.signing_link_id IS NOT NULL THEN
  SELECT * INTO link FROM public.cms_sponsor_signing_links l WHERE l.id=NEW.signing_link_id FOR UPDATE;
  IF NOT FOUND OR NEW.party<>'sponsor' OR NEW.user_id IS NOT NULL OR link.revoked_at IS NOT NULL OR link.consumed_at IS NOT NULL
   OR link.expires_at<=clock_timestamp() OR link.agreement_id<>NEW.agreement_id OR link.document_hash<>NEW.document_hash
   OR challenge.sponsor_id<>link.sponsor_id OR challenge.email<>link.recipient OR challenge.issued_at IS NULL
   OR challenge.consumed_at IS NULL OR challenge.expires_at<=challenge.consumed_at
   OR NEW.proof->>'email' IS DISTINCT FROM link.recipient OR NEW.proof->>'challengeId' IS DISTINCT FROM challenge.id
   OR NOT EXISTS(SELECT 1 FROM public.cms_sponsor_documents d JOIN public.cms_sponsor_records a ON a.id=d.agreement_id
    JOIN public.cms_sponsor_companies c ON c.id=d.sponsor_id
    WHERE d.agreement_id=link.agreement_id AND d.sponsor_id=link.sponsor_id AND d.document_hash=link.document_hash
     AND d.document_version=link.document_version AND a.kind='agreements' AND a.data->>'status'='awaiting-signature'
     AND jsonb_array_length(coalesce(a.data->'signatures','[]'::jsonb))=0 AND coalesce(c.data->>'deletedAt','')='')
  THEN RAISE EXCEPTION 'De gebonden ondertekenlink is niet meer geldig'; END IF;
  IF link.user_id IS NOT NULL AND NOT EXISTS(
   SELECT 1 FROM public.auth_user u JOIN public.cms_memberships m ON m.user_id=u.id JOIN public.cms_sponsor_memberships sm ON sm.user_id=u.id
   WHERE u.id=link.user_id AND lower(u.email)=link.recipient AND u.email_verified AND u.supabase_user_id IS NOT NULL
    AND m.active AND NOT coalesce(u.banned,false) AND sm.sponsor_id=link.sponsor_id AND 'signer'=ANY(sm.roles)
  ) THEN RAISE EXCEPTION 'De gebonden ontvanger is niet meer actief'; END IF;
  IF link.source_kind='agreement-delivery' AND NOT EXISTS(
   SELECT 1 FROM public.cms_sponsor_agreement_deliveries d WHERE d.id=link.delivery_id AND d.agreement_id=link.agreement_id
    AND d.sponsor_id=link.sponsor_id AND d.document_hash=link.document_hash AND d.document_version=link.document_version
    AND d.recipient=link.recipient AND d.signer_user_id IS NOT DISTINCT FROM link.user_id AND d.status='accepted'
  ) THEN RAISE EXCEPTION 'De overeenkomstverzending is niet meer geldig'; END IF;
  IF link.source_kind='document-agreement' AND NOT EXISTS(
   SELECT 1 FROM public.cms_sponsor_deliveries d WHERE d.id=link.delivery_id AND d.reference_id=link.agreement_id
    AND d.sponsor_id=link.sponsor_id AND d.kind='document-agreement' AND d.status='accepted'
    AND d.user_id IS NOT DISTINCT FROM link.user_id
  ) THEN RAISE EXCEPTION 'De documentverzending is niet meer geldig'; END IF;
 END IF;

 IF NEW.party='club' AND NOT EXISTS(
  SELECT 1 FROM public.cms_sponsor_signatures s WHERE s.agreement_id=NEW.agreement_id AND s.party='sponsor'
   AND ((s.signing_link_id IS NULL AND s.user_id<>NEW.user_id) OR
    (s.signing_link_id IS NOT NULL AND lower(s.proof->>'email')<>lower(challenge.email)
     AND NOT EXISTS(SELECT 1 FROM public.cms_sponsor_signing_links l WHERE l.id=s.signing_link_id AND l.user_id=NEW.user_id)))
 ) THEN RAISE EXCEPTION 'De sponsor tekent eerst; partijen gebruiken verschillende identiteiten'; END IF;
 RETURN NEW;
END $body$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION cms_preserve_sponsor_signing_link(),cms_validate_sponsor_signature() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON cms_sponsor_signing_links FROM PUBLIC,anon,authenticated,service_role;
DO $backend$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='duindorp_app') THEN
  GRANT SELECT,INSERT,UPDATE ON cms_sponsor_signing_links TO duindorp_app;
  CREATE POLICY duindorp_backend ON cms_sponsor_signing_links TO duindorp_app USING(true) WITH CHECK(true);
 END IF;
END $backend$;
