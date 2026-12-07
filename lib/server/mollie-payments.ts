import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {sqlClient} from '../../db';
import {CmsError} from './errors';
import {env} from './env';
import {workspaceActor,freshActor,requireDonorRight,requireWrite,workspaceLocks,requireActiveSponsor,workspaceRate} from './sponsor-access';
import {readMollieCredential} from './mollie-provider';
import {resolveMollieServerRoute,readMollieConfiguration} from './mollie-settings';
import {safeMollieAttempt,hasMollieSourceReview} from './mollie-webhook-status';
import type {Principal} from './permissions';
import {mollieCreateBody,performMollieCreate,retrieveMolliePayment,verifyMolliePayment,sourceStream,type MollieAttemptSnapshot,type MollieFinancialSource} from './mollie-payment-core';
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const inputSchema=z.object({operationId:z.string().uuid(),sourceKind:z.enum(['donors','sponsors']),sourceId:z.string().min(1).max(160),previousAttemptId:z.string().min(1).max(160).optional(),expectedMode:z.enum(['test','live']).optional()}).strict();
function right(p:Parameters<typeof requireWrite>[0],kind:MollieFinancialSource['kind']){if(kind==='donors')requireDonorRight(p,'invoice');else requireWrite(p,'sponsors','manage');}
function snapshot(row:any):MollieAttemptSnapshot{if(digest(row.snapshot_bytes)!==row.snapshot_hash)throw new CmsError('payment-integrity','De betaalpoging kon niet worden gecontroleerd.',409);return JSON.parse(row.snapshot_bytes);}
const safe=safeMollieAttempt;
async function source(tx:any,kind:MollieFinancialSource['kind'],id:string,openOnly=true,includeCancelled=false){
 const [row]=await tx`select data,sponsor_id from cms_sponsor_records where id=${id} and kind=${kind==='donors'?'donorInvoices':'invoices'} for update`;
 if(!row||openOnly&&row.data.status!=='open'||!openOnly&&!['open','paid',...(includeCancelled?['cancelled']:[])].includes(row.data.status))throw new CmsError('payment-source','Deze factuur staat niet open.',409);
 if(kind==='sponsors')await requireActiveSponsor(tx,row.sponsor_id);
 return {kind,id,number:row.data.number,amountCents:row.data.totalCents} as MollieFinancialSource;
}
/** Routes and activation are rechecked against the saved, verified configuration. */
export type MolliePaymentRuntime={resolveRoute:typeof resolveMollieServerRoute;readConfiguration:typeof readMollieConfiguration;transport:typeof fetch};
// The HTTP route uses these fixed production dependencies. Tests supply a local provider adapter.
export async function createInvoicePayment(request:Request,value:unknown,runtime:Partial<MolliePaymentRuntime>={}){
 const actor=await workspaceActor(request.headers);
 return createAuthorizedInvoicePayment(value,tx=>freshActor(tx,actor),runtime);
}
/** Internal capability flow supplies its own narrowly scoped, freshly checked principal. */
export async function createAuthorizedInvoicePayment(value:unknown,authorize:(tx:any)=>Promise<Principal>,runtime:Partial<MolliePaymentRuntime>={}){
 const services={resolveRoute:resolveMollieServerRoute,readConfiguration:readMollieConfiguration,transport:fetch,...runtime};
 const input=inputSchema.parse(value),sql=sqlClient();
 const row=await sql.begin(async tx=>{
  await workspaceLocks(tx);const p=await authorize(tx);right(p,input.sourceKind);
  await workspaceRate('mollie-create:'+p.id,30,60,tx);
  await source(tx,input.sourceKind,input.sourceId,false);
  const config=await services.readConfiguration(tx);
  if(await hasMollieSourceReview(tx,input.sourceKind,input.sourceId,input.expectedMode||config.settings.mode))throw new CmsError('payment-review','De club moet de eerdere betaalpogingen eerst controleren. Start geen nieuwe betaling.',409);
  const [old]=await tx`select * from cms_mollie_payment_attempts where operation_id=${input.operationId}::uuid`;
  if(old){if(old.source_kind!==input.sourceKind||old.source_id!==input.sourceId||old.actor_id!==p.id)throw new CmsError('operation-conflict','Deze opdracht hoort bij een andere betaalpoging.',409);snapshot(old);return old;}
  const financial=await source(tx,input.sourceKind,input.sourceId);
  const configured=await services.resolveRoute(sourceStream(input.sourceKind),undefined,tx);
  const {route,credential,settings,version,configHash}=configured;
  if(input.expectedMode&&route.mode!==input.expectedMode)throw new CmsError('payment-mode-changed','De betaalomgeving is gewijzigd. Controleer test of live en probeer opnieuw.',409);
  if(!(settings.environments[route.mode].paymentsEnabled as boolean))throw new CmsError('payments-disabled','Online betalingen zijn nog niet geactiveerd.',409);
  const [active]=await tx`select * from cms_mollie_payment_attempts where source_kind=${input.sourceKind} and source_id=${input.sourceId} and snapshot_bytes::jsonb->>'mode'=${route.mode} and status not in ('failed','canceled','expired')`;
  if(active)return active;
  const [previous]=await tx`select id from cms_mollie_payment_attempts where source_kind=${input.sourceKind} and source_id=${input.sourceId} and snapshot_bytes::jsonb->>'mode'=${route.mode} order by created_at desc limit 1`;
  if(previous&&input.previousAttemptId!==previous.id)throw new CmsError('payment-retry','Bevestig een nieuwe poging na de definitief afgesloten betaling.',409);
  if(!route.profile||!route.stream||credential.binding.authMode==='advanced-token'&&(!route.balance||!route.link))throw new CmsError('payment-route','Controleer de geregistreerde betaalroute.',409);
  const id=randomUUID(),frozen:Omit<MollieAttemptSnapshot,'request'>={id,source:financial,clubId:credential.binding.clubId,organizationId:credential.binding.organizationId,mode:route.mode,streamCode:sourceStream(input.sourceKind),profileId:route.profile.id,expectedBalanceId:route.balance?.id||'',linkVerification:route.link?.verifiedBy||'profile-key',linkVerifiedAt:route.link?.verifiedAt||settings.environments[route.mode].catalog.fetchedAt,catalogFetchedAt:settings.environments[route.mode].catalog.fetchedAt,configVersion:version,configHash,credentialBindingId:credential.binding.id,idempotencyKey:'duindorp-'+id,reference:[route.stream.referencePrefix,financial.number].filter(Boolean).join(' · '),createdAt:new Date().toISOString()};
  const bytes=JSON.stringify({...frozen,request:mollieCreateBody(frozen,credential,env().APP_BASE_URL)});
  const [created]=await tx`insert into cms_mollie_payment_attempts(id,operation_id,actor_id,source_kind,source_id,snapshot_bytes,snapshot_hash) values (${id},${input.operationId}::uuid,${p.id},${input.sourceKind},${input.sourceId},${bytes},${digest(bytes)}) returning *`;
  await tx`insert into cms_audit(id,actor_id,action,request_id,metadata) values (${randomUUID()},${p.id},'mollie-attempt-prepared',${input.operationId},${tx.json({attemptId:id,sourceId:input.sourceId,mode:route.mode})})`;
  return created;
 });
  if(!['prepared','uncertain'].includes(row.status))return safe(row);
 const frozen=snapshot(row),credential=await readMollieCredential(frozen.mode,frozen.credentialBindingId);
 // Recheck access after the durable preparation; an opened dialog never retains a revoked grant.
 await sql.begin(async tx=>{
  await workspaceLocks(tx);right(await authorize(tx),input.sourceKind);const financial=await source(tx,input.sourceKind,input.sourceId),config=await services.readConfiguration(tx);
  if(financial.number!==frozen.source.number||financial.amountCents!==frozen.source.amountCents)throw new CmsError('payment-source-changed','De vastgelegde factuur is gewijzigd. Controleer de bestaande betaalpoging.',409);
  if(input.expectedMode&&config.settings.mode!==input.expectedMode)throw new CmsError('payment-mode-changed','De betaalomgeving is gewijzigd. Controleer test of live en probeer opnieuw.',409);
  if(!(config.settings.environments[frozen.mode].paymentsEnabled as boolean))throw new CmsError('payments-disabled','Online betalingen zijn nog niet geactiveerd.',409);
  if(await hasMollieSourceReview(tx,input.sourceKind,input.sourceId,frozen.mode))throw new CmsError('payment-review','De club moet de eerdere betaalpogingen eerst controleren. Start geen nieuwe betaling.',409);
  const current=await services.resolveRoute(sourceStream(input.sourceKind),frozen.mode,tx);
  if(current.credential.binding.id!==frozen.credentialBindingId||current.credential.binding.organizationId!==frozen.organizationId||current.route.profile?.id!==frozen.profileId||(current.route.balance?.id||'')!==frozen.expectedBalanceId)throw new CmsError('payment-binding','De betaalverbinding is gewijzigd. Controleer de bestaande betaalpoging.',409);
 });
 try{
  const payment=await performMollieCreate(frozen,credential,services.transport);
  if(!/^tr_[a-zA-Z0-9]+$/.test(payment.id||''))throw new CmsError('payment-uncertain','Mollie heeft geen geldige betaalidentiteit bevestigd.',503);
  const checkout=payment._links?.checkout?.href;
  if(checkout&&(!/^https:\/\/(?:www\.)?mollie\.com\//.test(checkout)))throw new CmsError('payment-uncertain','De betaalretour kon niet worden gecontroleerd.',503);
  // Creation never settles an invoice; the independently fetched payment does that.
  return await sql.begin(async tx=>{
   const [saved]=await tx`update cms_mollie_payment_attempts set provider_id=${payment.id},checkout_url=${checkout||null},status='open',error_code=null,updated_at=now() where id=${row.id} and status in ('prepared','uncertain') returning *`;
   const current=saved||(await tx`select * from cms_mollie_payment_attempts where id=${row.id}`)[0];
   // Provider callbacks can race this commit. Always schedule an independent
   // fetch, including when the early callback could not find its provider ID.
   await tx`insert into cms_jobs(id,operation_id,kind,payload) values (${randomUUID()},${'mollie-payment-verify-'+row.id},'mollie-payment-verify',${tx.json({providerId:payment.id})}) on conflict(operation_id) do nothing`;
   return safe(current);
  });
 }catch(error){
  const code=error instanceof CmsError?error.code:'payment-uncertain';
  // Even validation errors remain recoverable under the same key; a time-out is never definitive failure.
  await sql`update cms_mollie_payment_attempts set status=${code==='payment-reconciliation'?'review':'uncertain'},review_reason=coalesce(review_reason,${code==='payment-reconciliation'?'creation-uncertain':null}),error_code=${code},updated_at=now() where id=${row.id} and provider_id is null`;
  throw error;
 }
}
const invoiceIdentity=z.object({sourceKind:z.enum(['donors','sponsors']),sourceId:z.string().min(1).max(160)}).strict();
/** Only financial staff can inspect a link; a checkout never grants CMS access. */
export async function readInvoicePayment(request:Request){
 const input=invoiceIdentity.parse(Object.fromEntries(new URL(request.url).searchParams)),actor=await workspaceActor(request.headers);
 return sqlClient().begin(async tx=>{
  const p=await freshActor(tx,actor);right(p,input.sourceKind);await source(tx,input.sourceKind,input.sourceId,false,true);
  const config=await readMollieConfiguration(tx),mode=config.settings.mode;
  const [attempt]=await tx`select a.*,bool_or(a.status='review' or a.error_code='financial-review-required' or a.review_reason is not null or (a.status in ('failed','canceled','expired') and a.provider_status='paid')) over() as financial_review,max(coalesce(a.review_reason,case when a.status in ('failed','canceled','expired') and a.provider_status='paid' then 'attempt-conflict' end)) over() as financial_review_reason,j.payload->>'webhookReceivedAt' as webhook_received_at from cms_mollie_payment_attempts a left join cms_jobs j on j.operation_id='mollie-payment-verify-'||a.id and j.kind='mollie-payment-verify' where a.source_kind=${input.sourceKind} and a.source_id=${input.sourceId} and a.snapshot_bytes::jsonb->>'mode'=${mode} order by a.created_at desc,a.id desc limit 1`;
  let enabled=false,reason='';
  try{const resolved=await resolveMollieServerRoute(sourceStream(input.sourceKind),mode,tx);enabled=resolved.settings.environments[mode].paymentsEnabled;reason=enabled?'':'Activeer online betalen bij de Mollie-instellingen.';}
  catch(error){if(!(error instanceof CmsError))throw error;reason=error.message;}
  return {mode,enabled,reason,attempt:attempt?safe(attempt):null};
 });
}
/** An explicit refresh retrieves Mollie's result; URL returns never settle invoices. */
export async function refreshInvoicePayment(request:Request,value:unknown){
 const input=invoiceIdentity.extend({action:z.literal('verify')}).parse(value),actor=await workspaceActor(request.headers);
 const providerId=await sqlClient().begin(async tx=>{
  const p=await freshActor(tx,actor);right(p,input.sourceKind);await source(tx,input.sourceKind,input.sourceId,false);
  await workspaceRate('mollie-verify:'+p.id,30,60,tx);
  const config=await readMollieConfiguration(tx),mode=config.settings.mode;
  const [attempt]=await tx`select * from cms_mollie_payment_attempts where source_kind=${input.sourceKind} and source_id=${input.sourceId} and snapshot_bytes::jsonb->>'mode'=${mode} order by created_at desc,id desc limit 1`;
  return attempt?.provider_id as string|undefined;
 });
 if(providerId)await processMollieWebhook(providerId);
 const url=new URL(request.url);url.search=new URLSearchParams({sourceKind:input.sourceKind,sourceId:input.sourceId}).toString();
 return readInvoicePayment(new Request(url,{headers:request.headers}));
}
const closedPaymentStatuses=new Set(['failed','canceled','expired']);
/** Old releases could flag a paid attempt merely because Mollie omitted empty
 * embeds. Only a fresh, complete provider check may release that legacy flag.
 * The bounded sibling scan also rules out an expired checkout that paid late.
 * This runs under the existing workspace lock, never beside another settlement. */
async function legacyReviewHasNoCompetingPayment(tx:any,current:any,frozen:MollieAttemptSnapshot){
 const siblings=await tx`select * from cms_mollie_payment_attempts where source_kind=${frozen.source.kind} and source_id=${frozen.source.id} and snapshot_bytes::jsonb->>'mode'=${frozen.mode} and id<>${current.id} order by id limit 9 for update`;
 if(siblings.length>8)throw new CmsError('payment-reconciliation-limit','Deze factuur heeft te veel eerdere betaalpogingen voor automatische hercontrole. Laat de betalingen afzonderlijk controleren.',409);
 if(siblings.some((row:any)=>!closedPaymentStatuses.has(row.status)||row.settled_at||row.review_reason||row.error_code==='financial-review-required'||row.provider_status==='paid'||!row.provider_id))return false;
 const checks=await Promise.all(siblings.map(async(row:any)=>{
  const previous=snapshot(row),credential=await readMollieCredential(previous.mode,previous.credentialBindingId,tx),payment=await retrieveMolliePayment(previous,credential,row.provider_id),verified=verifyMolliePayment(previous,credential,payment,row.provider_id);
  return closedPaymentStatuses.has(verified.status)&&!verified.review;
 }));
 return checks.every(Boolean);
}
export async function processMollieWebhook(providerId:string){
 if(!/^tr_[a-zA-Z0-9]+$/.test(providerId))throw new CmsError('payment-id','Ongeldige betaalmelding.',422);
 const sql=sqlClient(),[initial]=await sql`select id from cms_mollie_payment_attempts where provider_id=${providerId}`;
 if(!initial)return; // Never fetch arbitrary provider IDs supplied by an unauthenticated caller.
 let verificationVersion:string|undefined;
 try{
  await sql.begin(async tx=>{
   // Fetch under the same lock as settlement: an older open/paid response may
   // never overtake a newer paid/refund observation from another callback.
   await workspaceLocks(tx);
   const [current]=await tx`select *,updated_at::text as verification_version from cms_mollie_payment_attempts where id=${initial.id} for update`;
   verificationVersion=current.verification_version;
   const frozen=snapshot(current),credential=await readMollieCredential(frozen.mode,frozen.credentialBindingId,tx);
   const legacyReview=current.status==='review'&&!current.review_reason&&!current.settled_at&&current.provider_status==='paid';
   const payment=await retrieveMolliePayment(frozen,credential,providerId,fetch,legacyReview);
   const verified=verifyMolliePayment(frozen,credential,payment,providerId);
   const [invoice]=await tx`select data from cms_sponsor_records where id=${frozen.source.id} and kind=${frozen.source.kind==='donors'?'donorInvoices':'invoices'} for update`;
   // Older versions kept a terminal status beside a late paid observation only
   // when another checkout existed. This is actual historical conflict evidence,
   // even if a subsequent API failure overwrote its generic error code.
   const previousConflict=closedPaymentStatuses.has(current.status)&&current.provider_status==='paid';
   let review=verified.review||current.status==='review'||!!current.review_reason||current.error_code==='financial-review-required'||previousConflict,reviewReason=current.review_reason||(previousConflict?'attempt-conflict':null),recoveredLegacyReview=false;
   if(verified.review)reviewReason||='reversal';
   if(legacyReview&&verified.status==='paid'&&!verified.review){
    if(!invoice||invoice.data.status!=='open'||invoice.data.number!==frozen.source.number||invoice.data.totalCents!==frozen.source.amountCents)reviewReason='invoice-mismatch';
    else if(!await legacyReviewHasNoCompetingPayment(tx,current,frozen))reviewReason='attempt-conflict';
    else{review=false;recoveredLegacyReview=true;}
   }
   // A contradictory late observation must not reactivate an old reservation
   // beside a newer checkout, or roll back the warning on the unique index.
   const others=closedPaymentStatuses.has(current.status)&&(review||!closedPaymentStatuses.has(verified.status))?await tx`select id from cms_mollie_payment_attempts where source_kind=${frozen.source.kind} and source_id=${frozen.source.id} and snapshot_bytes::jsonb->>'mode'=${frozen.mode} and id<>${initial.id} and status not in ('failed','canceled','expired') for update`:[];
   if(others.length){review=true;reviewReason||='attempt-conflict';await tx`update cms_mollie_payment_attempts set status='review',review_reason=coalesce(review_reason,'attempt-conflict'),error_code='financial-review-required',updated_at=now() where id in ${tx(others.map(row=>row.id))}`;}
   if(frozen.mode==='live'&&verified.settle&&!current.settled_at&&!review){
    if(!invoice||invoice.data.status!=='open'||invoice.data.number!==frozen.source.number||invoice.data.totalCents!==frozen.source.amountCents){review=true;reviewReason||='invoice-mismatch';}
    else{
     await tx`update cms_sponsor_records set data=data||${tx.json({status:'paid',paidAt:new Date().toISOString(),paymentMethod:'mollie',...(frozen.source.kind==='donors'?{paymentReference:providerId}:{})})}::jsonb,version=version+1,updated_at=now() where id=${frozen.source.id}`;
     await tx`update cms_mollie_payment_attempts set settled_at=now() where id=${initial.id} and settled_at is null`;
     await tx`insert into cms_audit(id,actor_id,action,request_id,metadata) values (${randomUUID()},null,'mollie-payment-verified',${initial.id},${tx.json({attemptId:initial.id,providerId,sourceId:frozen.source.id,mode:frozen.mode})})`;
    }
   }
   if(recoveredLegacyReview&&!review)await tx`insert into cms_audit(id,actor_id,action,request_id,metadata) values (${randomUUID()},null,'mollie-legacy-review-reconciled',${initial.id},${tx.json({attemptId:initial.id,sourceId:frozen.source.id,mode:frozen.mode,evidence:'provider-payment-and-empty-reversal-collections-and-closed-sibling-payments'})})`;
   const status=others.length?current.status:review?'review':current.settled_at?'paid':verified.status;
   await tx`update cms_mollie_payment_attempts set status=${status},review_reason=${reviewReason},error_code=${review?'financial-review-required':null},provider_status=${verified.status},verified_at=now(),updated_at=now() where id=${initial.id}`;
   // Payment observations are response DTOs too: the live workspace must refresh
   // for pending/test/review outcomes as well as a newly settled live invoice.
   await tx`update cms_domain_revision set version=version+1 where id=true`;
  });
 }catch(error){
  // Do not overwrite a newer successful verification while this failure unwinds.
  const expectedVersion=verificationVersion;
  if(expectedVersion)await sql.begin(async tx=>{
   const changed=await tx`update cms_mollie_payment_attempts set error_code=${error instanceof CmsError?error.code:'payment-verification-unavailable'},updated_at=now() where id=${initial.id} and updated_at::text=${expectedVersion} returning id`;
   if(changed.length)await tx`update cms_domain_revision set version=version+1 where id=true`;
  });
  throw error;
 }
}
