// An older worker must never handle an attachment-aware delivery and silently
// omit its extra files during a rolling release or rollback.
export const SPONSOR_CONCEPT_MAIL_KINDS=['sponsor-concept-mail','sponsor-concept-mail-attachments-v1'] as const;
export const SPONSOR_AGREEMENT_MAIL_KINDS=['sponsor-agreement-delivery-mail','sponsor-agreement-delivery-mail-attachments-v1'] as const;
export function sponsorConceptMailJobKind(extras:unknown){return Array.isArray(extras)&&extras.length?SPONSOR_CONCEPT_MAIL_KINDS[1]:SPONSOR_CONCEPT_MAIL_KINDS[0];}
export function sponsorAgreementMailJobKind(extras:unknown){return Array.isArray(extras)&&extras.length?SPONSOR_AGREEMENT_MAIL_KINDS[1]:SPONSOR_AGREEMENT_MAIL_KINDS[0];}
export const isSponsorConceptMailJob=(kind:string)=>SPONSOR_CONCEPT_MAIL_KINDS.some(value=>value===kind);
export const isSponsorAgreementMailJob=(kind:string)=>SPONSOR_AGREEMENT_MAIL_KINDS.some(value=>value===kind);
