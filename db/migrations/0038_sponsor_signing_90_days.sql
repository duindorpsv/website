-- Only restore a delivered invitation that is still awaiting the sponsor.
-- The same locks as workspaceLocks serialize this repair with signing and withdrawal.
-- ALTER TABLE blocks concurrent writes. The guard is restored in the same atomic
-- statement, so a failed migration cannot leave link updates enabled.
DO $repair$
DECLARE
  lifetime CONSTANT interval := 90 * interval '24 hours';
BEGIN
  PERFORM pg_advisory_xact_lock(736403);
  PERFORM pg_advisory_xact_lock(736402);
  PERFORM pg_advisory_xact_lock(736499);

  ALTER TABLE public.cms_sponsor_signing_links DISABLE TRIGGER sponsor_signing_link_immutable;
  UPDATE public.cms_sponsor_signing_links AS l
     SET expires_at = l.created_at + lifetime
    FROM public.cms_sponsor_records AS a
    JOIN public.cms_sponsor_documents AS d ON d.agreement_id = a.id AND d.sponsor_id = a.sponsor_id
    JOIN public.cms_sponsor_companies AS c ON c.id = a.sponsor_id
   WHERE l.agreement_id = a.id AND l.sponsor_id = a.sponsor_id
     AND l.revoked_at IS NULL AND l.consumed_at IS NULL
     AND l.created_at + lifetime > statement_timestamp()
     AND l.expires_at < l.created_at + lifetime
     AND a.kind = 'agreements' AND a.data->>'status' = 'awaiting-signature'
     AND a.data->'signatures' = '[]'::jsonb
     AND NOT EXISTS (SELECT FROM public.cms_sponsor_signatures s WHERE s.agreement_id = a.id)
     AND coalesce(c.data->>'deletedAt','') = ''
     AND l.document_hash = d.document_hash AND l.document_version = d.document_version
     AND a.data->>'documentHash' = l.document_hash AND a.data->>'version' = l.document_version::text
     AND a.snapshot_bytes = d.snapshot_bytes
     AND (
       (l.source_kind = 'agreement-delivery' AND EXISTS (
         SELECT FROM public.cms_sponsor_agreement_deliveries m
          WHERE m.id = l.delivery_id AND m.status = 'accepted' AND m.agreement_id = l.agreement_id
            AND m.sponsor_id = l.sponsor_id AND m.document_hash = l.document_hash
            AND m.document_version = l.document_version AND m.recipient = l.recipient
            AND m.signer_user_id IS NOT DISTINCT FROM l.user_id
       ))
       OR (l.source_kind = 'document-agreement' AND EXISTS (
         SELECT FROM public.cms_sponsor_deliveries m
          WHERE m.id = l.delivery_id AND m.status = 'accepted' AND m.kind = 'document-agreement'
            AND m.reference_id = l.agreement_id AND m.sponsor_id = l.sponsor_id
            AND m.user_id IS NOT DISTINCT FROM l.user_id
       ))
     );
  ALTER TABLE public.cms_sponsor_signing_links ENABLE TRIGGER sponsor_signing_link_immutable;
END $repair$;
