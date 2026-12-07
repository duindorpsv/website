ALTER TABLE "cms_mollie_payment_attempts" ADD COLUMN "review_reason" text;--> statement-breakpoint
ALTER TABLE "cms_mollie_payment_attempts" ADD CONSTRAINT "cms_mollie_payment_attempts_review_reason_check" CHECK ("cms_mollie_payment_attempts"."review_reason" is null or "cms_mollie_payment_attempts"."review_reason" in ('reversal','invoice-mismatch','attempt-conflict','creation-uncertain'));--> statement-breakpoint
-- A transient API failure may change error_code, but must never erase the
-- evidence of an actual financial anomaly. Legacy NULL reasons stay unknown.
CREATE OR REPLACE FUNCTION cms_preserve_mollie_attempt() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Betaalpogingen blijven bewaard'; END IF;
 IF ROW(NEW.id,NEW.operation_id,NEW.actor_id,NEW.source_kind,NEW.source_id,NEW.snapshot_bytes,NEW.snapshot_hash,NEW.created_at) IS DISTINCT FROM ROW(OLD.id,OLD.operation_id,OLD.actor_id,OLD.source_kind,OLD.source_id,OLD.snapshot_bytes,OLD.snapshot_hash,OLD.created_at) THEN RAISE EXCEPTION 'De betaalpoging is onveranderlijk'; END IF;
 IF OLD.provider_id IS NOT NULL AND NEW.provider_id IS DISTINCT FROM OLD.provider_id THEN RAISE EXCEPTION 'De provideridentiteit blijft behouden'; END IF;
 IF OLD.settled_at IS NOT NULL AND NEW.settled_at IS DISTINCT FROM OLD.settled_at THEN RAISE EXCEPTION 'De financiële verwerking blijft behouden'; END IF;
 IF OLD.review_reason IS NOT NULL AND NEW.review_reason IS DISTINCT FROM OLD.review_reason THEN RAISE EXCEPTION 'De financiële controlereden blijft behouden'; END IF;
 RETURN NEW;
END $body$;
