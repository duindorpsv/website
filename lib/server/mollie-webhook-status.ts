import {createHash} from 'node:crypto';
import {sqlClient} from '../../db';
import type {MollieAttemptStatus,MollieMode,MollieWebhookSummary,MollieReviewReason} from '../cms/mollie-types';
import {CmsError} from './errors';
import {env} from './env';

export const MOLLIE_WEBHOOK_PATH='/api/sponsorship/payments/webhook';
export function mollieWebhookUrl(baseUrl:string){return new URL(MOLLIE_WEBHOOK_PATH,baseUrl).href;}
function timestamp(value:unknown){if(!value)return '';const date=new Date(value as string);return Number.isFinite(date.getTime())?date.toISOString():'';}
/** The projection exposes observations, never a frozen request or credentials. */
export function safeMollieAttempt(row:any):MollieAttemptStatus{
 if(createHash('sha256').update(row.snapshot_bytes).digest('hex')!==row.snapshot_hash)throw new CmsError('payment-integrity','De betaalpoging kon niet worden gecontroleerd.',409);
 const frozen=JSON.parse(row.snapshot_bytes);
 const previousConflict=['failed','canceled','expired'].includes(row.status)&&row.provider_status==='paid';
 const review=row.financial_review||row.status==='review'||row.error_code==='financial-review-required'||!!row.review_reason||previousConflict,reason=row.review_reason||row.financial_review_reason||(previousConflict?'attempt-conflict':null);
 const reviewReason=review&&['reversal','invoice-mismatch','attempt-conflict','creation-uncertain'].includes(reason)?reason as MollieReviewReason:undefined;
 return {id:row.id,status:review?'review':row.status,providerId:row.provider_id,checkoutUrl:review?null:row.checkout_url,errorCode:review?'financial-review-required':row.error_code,...(reviewReason?{reviewReason}:{}),mode:frozen.mode,webhookReceivedAt:timestamp(row.webhook_received_at),verifiedAt:timestamp(row.verified_at),providerStatus:row.provider_status||''};
}
export async function hasMollieSourceReview(tx:any,sourceKind:'sponsors'|'donors',sourceId:string,mode:MollieMode){const [row]=await tx`select 1 from cms_mollie_payment_attempts where source_kind=${sourceKind} and source_id=${sourceId} and snapshot_bytes::jsonb->>'mode'=${mode} and (status='review' or error_code='financial-review-required' or review_reason is not null or (status in ('failed','canceled','expired') and provider_status='paid')) limit 1`;return !!row;}
/** Batch projection for visible staff invoices; callers supply only authorized source IDs. */
export async function readMollieInvoiceStatuses(transaction:any,mode:MollieMode,sources:{sponsors:string[];donors:string[]}):Promise<Record<string,MollieAttemptStatus>>{
 if(!sources.sponsors.length&&!sources.donors.length)return {};
 const tx=transaction||sqlClient(),sponsors=sources.sponsors.length?tx`(a.source_kind='sponsors' and a.source_id in ${tx(sources.sponsors)})`:tx`false`,donors=sources.donors.length?tx`(a.source_kind='donors' and a.source_id in ${tx(sources.donors)})`:tx`false`;
 const rows=await tx`select distinct on (a.source_id) a.*,bool_or(a.status='review' or a.error_code='financial-review-required' or a.review_reason is not null or (a.status in ('failed','canceled','expired') and a.provider_status='paid')) over(partition by a.source_kind,a.source_id) as financial_review,max(coalesce(a.review_reason,case when a.status in ('failed','canceled','expired') and a.provider_status='paid' then 'attempt-conflict' end)) over(partition by a.source_kind,a.source_id) as financial_review_reason,j.payload->>'webhookReceivedAt' as webhook_received_at from cms_mollie_payment_attempts a left join cms_jobs j on j.operation_id='mollie-payment-verify-'||a.id and j.kind='mollie-payment-verify' where ((${sponsors}) or (${donors})) and a.snapshot_bytes::jsonb->>'mode'=${mode} order by a.source_id,a.created_at desc,a.id desc`;
 return Object.fromEntries(rows.map((row:any)=>[row.source_id,safeMollieAttempt(row)]));
}
/** Called only after the caller has checked its financial source/settings rights. */
export async function readMollieWebhookSummary(transaction:any,mode:MollieMode,sourceKind?:'sponsors'|'donors'):Promise<MollieWebhookSummary>{
 const tx=transaction||sqlClient(),scope=sourceKind?tx`and a.source_kind=${sourceKind}`:tx``;
 const [received]=await tx`select j.payload->>'webhookReceivedAt' as received_at from cms_mollie_payment_attempts a join cms_jobs j on j.operation_id='mollie-payment-verify-'||a.id and j.kind='mollie-payment-verify' where a.snapshot_bytes::jsonb->>'mode'=${mode} ${scope} and j.payload->>'webhookReceivedAt' is not null order by j.payload->>'webhookReceivedAt' desc,a.id desc limit 1`;
 const [verified]=await tx`select a.verified_at,a.provider_status from cms_mollie_payment_attempts a where a.snapshot_bytes::jsonb->>'mode'=${mode} ${scope} and a.verified_at is not null order by a.verified_at desc,a.id desc limit 1`;
 const [latest]=await tx`select a.error_code from cms_mollie_payment_attempts a where a.snapshot_bytes::jsonb->>'mode'=${mode} ${scope} order by a.updated_at desc,a.id desc limit 1`;
 return {url:mollieWebhookUrl(env().APP_BASE_URL),registration:'per-payment',configured:true,mode,lastReceivedAt:timestamp(received?.received_at),lastVerifiedAt:timestamp(verified?.verified_at),lastStatus:verified?.provider_status||'',lastErrorCode:latest?.error_code||''};
}
