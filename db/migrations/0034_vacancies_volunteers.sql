CREATE TABLE "cms_vacancy_application_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_application_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancy_applications" (
	"id" text PRIMARY KEY NOT NULL,
	"reference" text NOT NULL,
	"vacancy_id" text,
	"data" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"operation_id" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cms_vacancy_applications_reference_unique" UNIQUE("reference"),
	CONSTRAINT "cms_vacancy_applications_operation_id_unique" UNIQUE("operation_id")
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_applications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancy_counters" (
	"kind" text NOT NULL,
	"year" integer NOT NULL,
	"value" integer NOT NULL,
	CONSTRAINT "cms_vacancy_counters_kind_year_pk" PRIMARY KEY("kind","year")
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_counters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancy_mail_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"kind" text NOT NULL,
	"operation_key" text,
	"actor_id" text,
	"recipient" text,
	"subject" text,
	"body" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"provider_id" text,
	"job_id" text,
	"first_attempt_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"error_code" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cms_vacancy_mail_deliveries_operation_key_unique" UNIQUE("operation_key"),
	CONSTRAINT "cms_vacancy_mail_deliveries_provider_id_unique" UNIQUE("provider_id")
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_mail_deliveries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancy_onboarding" (
	"id" text PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"data" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "cms_vacancy_onboarding_application_id_unique" UNIQUE("application_id")
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_onboarding" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancy_operations" (
	"actor_id" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"request_hash" text NOT NULL,
	"scope_hash" text NOT NULL,
	"command" text NOT NULL,
	"record_id" text,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cms_vacancy_operations_actor_id_operation_id_pk" PRIMARY KEY("actor_id","operation_id")
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_operations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancy_placements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"application_id" text NOT NULL,
	"vacancy_id" text NOT NULL,
	"person_id" text NOT NULL,
	"function_id" text NOT NULL,
	"start_date" text NOT NULL,
	"appointment_confirmed" boolean DEFAULT false NOT NULL,
	"appointment_reference" text,
	"actor_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cms_vacancy_placements_application_id_unique" UNIQUE("application_id")
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_placements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancy_publications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vacancy_id" text NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"actor_id" text NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_publications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancies" (
	"id" text PRIMARY KEY NOT NULL,
	"reference" text NOT NULL,
	"slug" text NOT NULL,
	"data" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cms_vacancies_reference_unique" UNIQUE("reference"),
	CONSTRAINT "cms_vacancies_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "cms_vacancies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancy_revision" (
	"id" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_revision" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cms_vacancy_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"version" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cms_vacancy_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cms_vacancy_application_events" ADD CONSTRAINT "cms_vacancy_application_events_application_id_cms_vacancy_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."cms_vacancy_applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_applications" ADD CONSTRAINT "cms_vacancy_applications_vacancy_id_cms_vacancies_id_fk" FOREIGN KEY ("vacancy_id") REFERENCES "public"."cms_vacancies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_mail_deliveries" ADD CONSTRAINT "cms_vacancy_mail_deliveries_application_id_cms_vacancy_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."cms_vacancy_applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_mail_deliveries" ADD CONSTRAINT "cms_vacancy_mail_deliveries_actor_id_auth_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_mail_deliveries" ADD CONSTRAINT "cms_vacancy_mail_deliveries_job_id_cms_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."cms_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_onboarding" ADD CONSTRAINT "cms_vacancy_onboarding_application_id_cms_vacancy_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."cms_vacancy_applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_operations" ADD CONSTRAINT "cms_vacancy_operations_actor_id_auth_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_placements" ADD CONSTRAINT "cms_vacancy_placements_application_id_cms_vacancy_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."cms_vacancy_applications"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_placements" ADD CONSTRAINT "cms_vacancy_placements_vacancy_id_cms_vacancies_id_fk" FOREIGN KEY ("vacancy_id") REFERENCES "public"."cms_vacancies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_placements" ADD CONSTRAINT "cms_vacancy_placements_person_id_cms_records_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."cms_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_placements" ADD CONSTRAINT "cms_vacancy_placements_function_id_cms_directory_assignments_id_fk" FOREIGN KEY ("function_id") REFERENCES "public"."cms_directory_assignments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_placements" ADD CONSTRAINT "cms_vacancy_placements_actor_id_auth_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_publications" ADD CONSTRAINT "cms_vacancy_publications_vacancy_id_cms_vacancies_id_fk" FOREIGN KEY ("vacancy_id") REFERENCES "public"."cms_vacancies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cms_vacancy_publications" ADD CONSTRAINT "cms_vacancy_publications_actor_id_auth_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."auth_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vacancy_event_application_idx" ON "cms_vacancy_application_events" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE INDEX "vacancy_application_vacancy_idx" ON "cms_vacancy_applications" USING btree ("vacancy_id","created_at");--> statement-breakpoint
CREATE INDEX "vacancy_mail_application_idx" ON "cms_vacancy_mail_deliveries" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE INDEX "vacancy_operation_created_idx" ON "cms_vacancy_operations" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "vacancy_publication_version_idx" ON "cms_vacancy_publications" USING btree ("vacancy_id","version");--> statement-breakpoint
CREATE INDEX "vacancy_updated_idx" ON "cms_vacancies" USING btree ("updated_at");--> statement-breakpoint
ALTER TABLE cms_vacancies ADD CONSTRAINT vacancy_positive_version CHECK(version>0 AND (data->>'version')::integer=version),
 ADD CONSTRAINT vacancy_capacity CHECK((data->>'filled')::integer>=0 AND (data->>'positions')::integer>=(data->>'filled')::integer),
 ADD CONSTRAINT vacancy_publication_status CHECK(data->>'publication' IN ('draft','review','scheduled','published','archived')),
 ADD CONSTRAINT vacancy_recruitment_status CHECK(data->>'recruitment' IN ('open','paused','filled','closed'));
ALTER TABLE cms_vacancy_applications ADD CONSTRAINT vacancy_application_positive_version CHECK(version>0 AND (data->>'version')::integer=version),
 ADD CONSTRAINT vacancy_application_hash CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 ADD CONSTRAINT vacancy_application_status CHECK(data->>'status' IN ('new','contacted','meeting','agreed','started','closed','withdrawn','no-match'));
ALTER TABLE cms_vacancy_publications ADD CONSTRAINT vacancy_publication_positive_version CHECK(version>0);
ALTER TABLE cms_vacancy_operations ADD CONSTRAINT vacancy_operation_hash CHECK(request_hash ~ '^[a-f0-9]{64}$' AND scope_hash ~ '^[a-f0-9]{64}$');
ALTER TABLE cms_vacancy_counters ADD CONSTRAINT vacancy_counter_value CHECK(value>0 AND kind IN ('VAC','REA'));
ALTER TABLE cms_vacancy_settings ADD CONSTRAINT vacancy_settings_singleton CHECK(id='club' AND version>=0);
ALTER TABLE cms_vacancy_revision ADD CONSTRAINT vacancy_revision_singleton CHECK(id='club' AND version>=0);
ALTER TABLE cms_vacancy_mail_deliveries ADD CONSTRAINT vacancy_mail_status CHECK(status IN ('draft','queued','processing','accepted','delivered','failed','uncertain','cancelled')),
 ADD CONSTRAINT vacancy_mail_version CHECK(version>0);
--> statement-breakpoint
CREATE FUNCTION cms_preserve_vacancy_history() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 RAISE EXCEPTION 'Vacaturepublicaties en idempotentiebewijs zijn onveranderlijk';
END $body$;
CREATE TRIGGER vacancy_publications_immutable BEFORE UPDATE OR DELETE ON cms_vacancy_publications FOR EACH ROW EXECUTE FUNCTION cms_preserve_vacancy_history();
CREATE TRIGGER vacancy_operations_immutable BEFORE UPDATE OR DELETE ON cms_vacancy_operations FOR EACH ROW EXECUTE FUNCTION cms_preserve_vacancy_history();
CREATE FUNCTION cms_preserve_vacancy_record() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Vacaturedossiers worden beheerd geanonimiseerd'; END IF;
 IF TG_OP='INSERT' THEN
  IF TG_TABLE_NAME='cms_vacancy_applications' AND NOT (NEW.data ? 'sourceVacancySnapshot') THEN
   NEW.data=jsonb_set(NEW.data,'{sourceVacancySnapshot}',coalesce(NEW.data->'vacancySnapshot','null'::jsonb));
  END IF;
  RETURN NEW;
 END IF;
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.reference IS DISTINCT FROM OLD.reference OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'De recordversie moet precies één stap stijgen'; END IF;
 IF TG_TABLE_NAME='cms_vacancy_applications' THEN
  IF NEW.operation_id IS DISTINCT FROM OLD.operation_id OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
   OR NEW.data->'sourceVacancySnapshot' IS DISTINCT FROM OLD.data->'sourceVacancySnapshot' THEN
   RAISE EXCEPTION 'De oorspronkelijke inzending en vacatureversie zijn onveranderlijk';
  END IF;
 END IF;
 RETURN NEW;
END $body$;
CREATE TRIGGER vacancy_record_version BEFORE UPDATE OR DELETE ON cms_vacancies FOR EACH ROW EXECUTE FUNCTION cms_preserve_vacancy_record();
CREATE TRIGGER vacancy_application_version BEFORE INSERT OR UPDATE OR DELETE ON cms_vacancy_applications FOR EACH ROW EXECUTE FUNCTION cms_preserve_vacancy_record();
REVOKE ALL ON FUNCTION cms_preserve_vacancy_history(),cms_preserve_vacancy_record() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON cms_vacancies,cms_vacancy_publications,cms_vacancy_applications,cms_vacancy_application_events,cms_vacancy_onboarding,cms_vacancy_placements,cms_vacancy_operations,cms_vacancy_mail_deliveries,cms_vacancy_settings,cms_vacancy_revision,cms_vacancy_counters FROM PUBLIC,anon,authenticated,service_role;
DO $backend$
DECLARE target text;
BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='duindorp_app') THEN
  GRANT SELECT,INSERT,UPDATE ON cms_vacancies,cms_vacancy_applications,cms_vacancy_onboarding,cms_vacancy_mail_deliveries,cms_vacancy_settings,cms_vacancy_revision,cms_vacancy_counters TO duindorp_app;
  GRANT SELECT,INSERT ON cms_vacancy_publications,cms_vacancy_placements,cms_vacancy_operations TO duindorp_app;
  GRANT SELECT,INSERT,DELETE ON cms_vacancy_application_events TO duindorp_app;
  FOREACH target IN ARRAY ARRAY['cms_vacancies','cms_vacancy_publications','cms_vacancy_applications','cms_vacancy_application_events','cms_vacancy_onboarding','cms_vacancy_placements','cms_vacancy_operations','cms_vacancy_mail_deliveries','cms_vacancy_settings','cms_vacancy_revision','cms_vacancy_counters'] LOOP
   EXECUTE format('CREATE POLICY duindorp_backend ON %I TO duindorp_app USING(true) WITH CHECK(true)',target);
  END LOOP;
 END IF;
END $backend$;
