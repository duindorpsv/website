import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {sqlClient} from '../../db';
import {validatedInvoicePaymentUrl,isInvoicePaymentEntryUrl} from '../cms/invoice-payment-link';
import {buildSponsorInvoicePdf} from '../cms/sponsor-pdf';
import {sponsorSnapshotBytes} from '../cms/sponsorship';
import {buildDonorInvoicePdf,donorInvoiceSnapshot} from './donor-invoice-pdf';
import {donorInvoiceSchema} from '../cms/sponsorship-schema';
import {workspaceActor,freshActor,workspaceLocks,workspaceRate,requireWrite,requireDonorRight,requireActiveSponsor} from './sponsor-access';
import {actorPrincipal,verifyOrigin,type Principal} from './permissions';
import {readDomainStore,sorted} from './sponsor-store';
import {sponsorPdfAssets} from './sponsor-concepts';
import {createInvoicePayment,readInvoicePayment,refreshInvoicePayment,processMollieWebhook} from './mollie-payments';
import {readMollieConfiguration,resolveMollieServerRoute} from './mollie-settings';
import {sourceStream} from './mollie-payment-core';
import {sendMail} from './mail';
import {env} from './env';
import {CmsError} from './errors';
import {readResendStatuses} from './resend-status';
import type {SponsorInvoice,DonorInvoice} from '../cms/sponsorship-types';
import {prepareInvoicePaymentLink,invoicePaymentLinkUrl,readInvoicePaymentLink,invalidInvoicePaymentLink} from './mollie-invoice-links';
import {hasMollieSourceReview} from './mollie-webhook-status';

const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const identity=z.object({sourceKind:z.enum(['sponsors','donors']),sourceId:z.string().min(1).max(160)}).strict();
type Identity=z.infer<typeof identity>;
const inputSchema=identity.extend({operationId:z.string().uuid(),action:z.enum(['send','retry']),deliveryId:z.string().uuid().optional()}).strict();
const closed=new Set(['failed','canceled','expired']);
const escape=(value:string)=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const frozenSchema=z.object({financialHash:z.string().regex(/^[a-f0-9]{64}$/),attemptId:z.string().uuid(),paymentUrl:z.string(),pdfHash:z.string().regex(/^[a-f0-9]{64}$/),message:z.object({to:z.array(z.string().email()).length(1),subject:z.string(),text:z.string(),html:z.string(),messageId:z.string(),fromAddress:z.string().email(),replyTo:z.string().email(),attachments:z.array(z.object({filename:z.string(),content:z.string()})).length(1)})});
function frozen(row:any){
 if(hash(row.snapshot_bytes)!==row.snapshot_hash)throw new CmsError('invoice-mail-integrity','De vastgelegde factuurmail kon niet worden gecontroleerd.',409);
 const value=frozenSchema.parse(JSON.parse(row.snapshot_bytes));
 validatedInvoicePaymentUrl(value.paymentUrl,env().APP_BASE_URL);
 if(hash(Buffer.from(value.message.attachments[0].content,'base64'))!==value.pdfHash)throw new CmsError('invoice-mail-integrity','De vastgelegde factuurbijlage is gewijzigd.',409);
 return value;
}
function right(p:Principal,kind:Identity['sourceKind']){if(kind==='donors')requireDonorRight(p,'invoice');else requireWrite(p,'sponsors','manage');}
function projection(row:any){const data=frozen(row);return {id:row.id,status:row.status,recipient:data.message.to[0],createdAt:new Date(row.created_at).toISOString(),acceptedAt:row.accepted_at?new Date(row.accepted_at).toISOString():'',error:row.error||'',paymentLink:isInvoicePaymentEntryUrl(data.paymentUrl,env().APP_BASE_URL)?'durable' as const:'checkout' as const};}
/** The financial identity excludes mutable settlement and delivery metadata. */
export async function invoiceContext(tx:any,p:Principal,input:Identity,openOnly=false){
 right(p,input.sourceKind);
 const [record]=await tx`select * from cms_sponsor_records where id=${input.sourceId} and kind=${input.sourceKind==='donors'?'donorInvoices':'invoices'}`;
 if(!record)throw new CmsError('missing','Factuur niet gevonden.',404);
 let invoice:any,agreement:any,financial:unknown,recipient:string;
 if(input.sourceKind==='donors'){
  invoice=donorInvoiceSchema.parse(record.data);financial=donorInvoiceSnapshot(invoice);
  const [document]=await tx`select snapshot_bytes,document_hash from cms_donor_invoice_documents where invoice_id=${input.sourceId}`;
  if(!document||hash(document.snapshot_bytes)!==document.document_hash||JSON.stringify(sorted(JSON.parse(document.snapshot_bytes)))!==JSON.stringify(sorted(financial)))throw new CmsError('invoice-integrity','Het oorspronkelijke factuurarchief is gewijzigd.',409);
  recipient=invoice.recipient.email;
 }else{
  await requireActiveSponsor(tx,record.sponsor_id);
  const {state}=await readDomainStore(tx,p,{companyId:record.sponsor_id});
  invoice=state.sponsorship!.invoices.find(row=>row.id===input.sourceId);
  agreement=state.sponsorship!.agreements.find(row=>row.id===invoice?.agreementId);
  if(!invoice||!agreement||agreement.sponsorId!==record.sponsor_id)throw new CmsError('invoice-integrity','De factuur hoort niet bij een vastgelegde overeenkomst.',409);
  const bytes=sponsorSnapshotBytes(agreement),[document]=await tx`select document_hash,snapshot_bytes from cms_sponsor_documents where agreement_id=${agreement.id}`;
  if(!document||document.document_hash!==agreement.documentHash||document.snapshot_bytes!==bytes)throw new CmsError('invoice-integrity','De vastgelegde overeenkomst is gewijzigd.',409);
  const {status:_status,paidAt:_paid,paymentMethod:_method,...issued}=invoice;
  financial={invoice:issued,agreementHash:agreement.documentHash};
  recipient=agreement.snapshot.contract?.company.invoiceEmail||agreement.snapshot.sponsorEmail;
 }
 if(openOnly&&invoice.status!=='open')throw new CmsError('invoice-mail-status','Alleen een openstaande factuur kan als betaalverzoek worden verstuurd.',409);
 return {invoice,agreement,recipient,financialHash:hash(JSON.stringify(sorted(financial)))};
}
function invoiceAttemptMatches(row:any,input:Identity,invoice:{number:string;totalCents:number},routing:Awaited<ReturnType<typeof resolveMollieServerRoute>>){
 if(hash(row.snapshot_bytes)!==row.snapshot_hash)throw new CmsError('payment-integrity','De betaalpoging is gewijzigd.',409);
 const attempt=JSON.parse(row.snapshot_bytes);
 if(attempt.mode!=='live'||attempt.source.kind!==input.sourceKind||attempt.source.id!==input.sourceId||attempt.source.number!==invoice.number||attempt.source.amountCents!==invoice.totalCents)throw new CmsError('payment-integrity','De betaallink hoort niet bij deze factuur.',409);
 return attempt.streamCode===sourceStream(input.sourceKind)&&(row.status!=='open'||attempt.profileId===routing.route.profile?.id&&attempt.expectedBalanceId===(routing.route.balance?.id||'')&&attempt.organizationId===routing.credential.binding.organizationId&&attempt.credentialBindingId===routing.credential.binding.id);
}
/** Read-only downloads never create a payment or change an invoice archive. */
export async function invoicePaymentUrl(tx:any,input:Identity,invoice:{number:string;totalCents:number;status:string}){
 if(invoice.status!=='open')return undefined;
 if(await hasMollieSourceReview(tx,input.sourceKind,input.sourceId,'live'))return undefined;
 let routing:Awaited<ReturnType<typeof resolveMollieServerRoute>>;
 try{
  const config=await readMollieConfiguration(tx);
  if(config.settings.mode!=='live'||!config.settings.environments.live.paymentsEnabled)return undefined;
  routing=await resolveMollieServerRoute(sourceStream(input.sourceKind),'live',tx);
 }catch(error){if(error instanceof CmsError)return undefined;throw error;}
 const [row]=await tx`select * from cms_mollie_payment_attempts where source_kind=${input.sourceKind} and source_id=${input.sourceId} and snapshot_bytes::jsonb->>'mode'='live' order by created_at desc,id desc limit 1`;
 if(!row||!['open','failed','canceled','expired'].includes(row.status)||row.error_code||!row.provider_id||!row.checkout_url)return undefined;
 if(!invoiceAttemptMatches(row,input,invoice,routing))return undefined;
 const links=await tx`select * from cms_invoice_payment_links where source_kind=${input.sourceKind} and source_id=${input.sourceId} and revoked_at is null order by created_at desc,id desc`;
 for(const link of links){
  try{const context=await invoiceContext(tx,await actorPrincipal(link.created_by,tx),input,true);if(link.financial_hash===context.financialHash)return invoicePaymentLinkUrl(link);}
  catch(error){if(error instanceof CmsError&&[401,403].includes(error.status))continue;throw error;}
 }
 return undefined;
}
async function payable(tx:any,input:Identity,context:Awaited<ReturnType<typeof invoiceContext>>,attemptId?:string,frozenUrl?:string,issuer?:Principal){
 const config=await readMollieConfiguration(tx);
 if(config.settings.mode!=='live'||!config.settings.environments.live.paymentsEnabled)throw new CmsError('invoice-mail-live','Activeer geverifieerde livebetalingen voordat je deze factuur met betaallink verstuurt.',409);
 const routing=await resolveMollieServerRoute(sourceStream(input.sourceKind),'live',tx);
 if(await hasMollieSourceReview(tx,input.sourceKind,input.sourceId,'live'))throw new CmsError('invoice-mail-payment','De club moet de eerdere betaalpogingen eerst controleren. Verstuur nog geen nieuw betaalverzoek.',409);
 const [attempt]=await tx`select * from cms_mollie_payment_attempts where source_kind=${input.sourceKind} and source_id=${input.sourceId} and snapshot_bytes::jsonb->>'mode'='live' order by created_at desc,id desc limit 1`;
 if(attempt&&!invoiceAttemptMatches(attempt,input,context.invoice,routing))throw new CmsError('invoice-mail-payment','De betaalverbinding is gewijzigd. Controleer de bestaande betaling voordat je opnieuw verstuurt.',409);
 if(frozenUrl&&isInvoicePaymentEntryUrl(frozenUrl,env().APP_BASE_URL)){
  const link=await readInvoicePaymentLink(tx,new URL(frozenUrl).hash.slice(6));
  if(link.source_kind!==input.sourceKind||link.source_id!==input.sourceId||link.financial_hash!==context.financialHash)throw invalidInvoicePaymentLink();
  await invoiceContext(tx,await actorPrincipal(link.created_by,tx),input,true);
  if(!attempt||!['open','failed','canceled','expired'].includes(attempt.status)||attempt.error_code)throw new CmsError('invoice-mail-payment','De betaling is in behandeling of moet worden gecontroleerd. Vernieuw de betaalstatus voordat je verstuurt.',409);
  return {url:frozenUrl,attempt};
 }
 const url=frozenUrl?validatedInvoicePaymentUrl(attempt?.checkout_url):issuer?invoicePaymentLinkUrl(await prepareInvoicePaymentLink(tx,{...input,financialHash:context.financialHash,createdBy:issuer.id})):await invoicePaymentUrl(tx,input,context.invoice);
 if(attempt?.status!=='open'||attempt?.error_code)throw new CmsError('invoice-mail-payment','De betaling is in behandeling, afgesloten of moet worden gecontroleerd. Maak zo nodig een nieuwe factuurmail.',409);
 if(!url||!attempt||attemptId&&attempt.id!==attemptId)throw new CmsError('invoice-mail-payment','De betaling is in behandeling, afgesloten of moet worden gecontroleerd. Vernieuw de betaalstatus voordat je verstuurt.',409);
 return {url,attempt};
}
export async function readInvoiceMail(request:Request){
 const input=identity.parse(Object.fromEntries(new URL(request.url).searchParams)),actor=await workspaceActor(request.headers);
 const result=await sqlClient().begin(async tx=>{
  const context=await invoiceContext(tx,await freshActor(tx,actor),input);
  const sourceReview=await hasMollieSourceReview(tx,input.sourceKind,input.sourceId,'live');
  const rows=await tx`select d.*,(select a.metadata->'providerIds'->>0 from cms_audit a where a.action='invoice-mail-accepted' and a.request_id=d.id::text order by a.created_at desc limit 1) as provider_id from cms_invoice_mail_deliveries d where d.source_kind=${input.sourceKind} and d.source_id=${input.sourceId} order by d.created_at desc,d.id desc limit 25`;
  const statuses=await readResendStatuses(tx,rows.map(row=>({key:row.id,messageId:frozen(row).message.messageId,providerId:row.provider_id}))),[latest]=await tx`select id,status,error_code from cms_mollie_payment_attempts where source_kind=${input.sourceKind} and source_id=${input.sourceId} and snapshot_bytes::jsonb->>'mode'='live' order by created_at desc,id desc limit 1`;
  return {invoice:{number:context.invoice.number,status:context.invoice.status,totalCents:context.invoice.totalCents,recipient:context.recipient},deliveries:rows.map(row=>{const data=frozen(row),view=projection(row),retrySafe=!sourceReview&&context.invoice.status==='open'&&!['accepted','cancelled'].includes(row.status)&&(!row.first_attempt_at||Date.now()-new Date(row.first_attempt_at).getTime()<=23*3600000)&&data.financialHash===context.financialHash&&(view.paymentLink==='durable'||latest?.id===data.attemptId&&latest.status==='open'&&!latest.error_code);return {...view,retrySafe,...(statuses.has(row.id)?{webhook:statuses.get(row.id)}:{})};})};
 });
 return {ok:true,...result,payment:await readInvoicePayment(request)};
}
/** Read-side overview projection. The caller supplies only already-authorized invoices. */
export async function enrichInvoiceMailStatuses(tx:any,invoices:(SponsorInvoice|DonorInvoice)[],sourceKind:Identity['sourceKind']){
 if(!invoices.length)return;
 // Select only the latest intentional mailing and its correlation metadata, not
 // the complete frozen PDF/message payload for every row in the invoice table.
 const rows=await tx`select distinct on (d.source_id) d.id,d.source_id,d.status,d.created_at,d.snapshot_bytes::jsonb->'message'->>'messageId' as message_id,d.snapshot_bytes::jsonb->'message'->'to'->>0 as recipient,(select a.metadata->'providerIds'->>0 from cms_audit a where a.action='invoice-mail-accepted' and a.request_id=d.id::text order by a.created_at desc limit 1) as provider_id from cms_invoice_mail_deliveries d where d.source_kind=${sourceKind} and d.source_id in ${tx(invoices.map(invoice=>invoice.id))} order by d.source_id,d.created_at desc,d.id desc`;
 for(const row of rows)if(row.message_id!=='invoice-mail-'+row.id)throw new CmsError('invoice-mail-integrity','De vastgelegde factuurmail kon niet worden gecontroleerd.',409);
 const statuses=await readResendStatuses(tx,rows.map((row:any)=>({key:row.id,messageId:row.message_id,providerId:row.provider_id}))),byInvoice=new Map(rows.map((row:any)=>[row.source_id,row]));
 for(const invoice of invoices){
  const row=byInvoice.get(invoice.id) as any;if(!row)continue;
  Object.assign(invoice,{mailDelivery:{status:row.status,recipient:z.string().email().max(254).parse(row.recipient),createdAt:new Date(row.created_at).toISOString(),...(statuses.has(row.id)?{webhook:statuses.get(row.id)}:{})}});
 }
}
export type InvoiceMailRuntime={readPayment:typeof readInvoicePayment;createPayment:typeof createInvoicePayment;refreshPayment:typeof refreshInvoicePayment};
/** One new operation means one intentional mailing; retries retain its bytes and key. */
export async function requestInvoiceMail(request:Request,value:unknown,runtime:Partial<InvoiceMailRuntime>={}){
 verifyOrigin(request);const input=inputSchema.parse(value),actor=await workspaceActor(request.headers),sql=sqlClient();
 const services={readPayment:readInvoicePayment,createPayment:createInvoicePayment,refreshPayment:refreshInvoicePayment,...runtime};
 const existing=await sql.begin(async tx=>{
  await workspaceLocks(tx);const p=await freshActor(tx,actor);await invoiceContext(tx,p,input,true);await workspaceRate('invoice-mail:'+p.id,20,60,tx);
  const [old]=await tx`select * from cms_invoice_mail_deliveries where operation_id=${input.operationId}::uuid`;
  if(old){if(old.actor_id!==p.id||old.source_kind!==input.sourceKind||old.source_id!==input.sourceId)throw new CmsError('operation-conflict','Deze verzendopdracht hoort bij een andere factuur.',409);return old;}
  if(input.action==='retry'){
   const [row]=await tx`select * from cms_invoice_mail_deliveries where id=${input.deliveryId||input.operationId}::uuid and source_kind=${input.sourceKind} and source_id=${input.sourceId}`;
   if(!row)throw new CmsError('missing','Deze verzending bestaat niet.',404);
   if(row.status==='accepted'||row.status==='cancelled')return row;
   if(row.first_attempt_at&&Date.now()-new Date(row.first_attempt_at).getTime()>23*3600000)throw new CmsError('invoice-mail-check','Controleer de eerdere verzending voordat je bewust een nieuwe factuurmail verstuurt; de veilige herhaaltermijn is voorbij.',409);
   const context=await invoiceContext(tx,p,input,true),data=frozen(row);await payable(tx,input,context,data.attemptId,data.paymentUrl);
   if(context.financialHash!==data.financialHash||context.recipient.toLowerCase()!==data.message.to[0])throw new CmsError('invoice-mail-integrity','De vastgelegde factuur of ontvanger is gewijzigd.',409);
   // A revoked former sender cannot be replaced inside an existing intent.
   right(await actorPrincipal(row.actor_id,tx),input.sourceKind);
   await tx`update cms_invoice_mail_deliveries set status='queued',error=null where id=${row.id}`;
   await queue(tx,row.id);return {...row,status:'queued',error:null};
  }
  return null;
 });
 if(existing)return {ok:true,delivery:projection(existing)};
 const query=new URL(request.url);query.search=new URLSearchParams({sourceKind:input.sourceKind,sourceId:input.sourceId}).toString();
 let payment=await services.readPayment(new Request(query,{headers:request.headers}));
 if(payment.mode!=='live'||!payment.enabled)throw new CmsError('invoice-mail-live','Activeer geverifieerde livebetalingen voordat je deze factuur met betaallink verstuurt.',409);
 if(payment.attempt?.providerId)payment=await services.refreshPayment(request,{action:'verify',sourceKind:input.sourceKind,sourceId:input.sourceId});
 if(!payment.attempt||closed.has(payment.attempt.status)||['prepared','uncertain'].includes(payment.attempt.status)){
  await services.createPayment(request,{operationId:input.operationId,sourceKind:input.sourceKind,sourceId:input.sourceId,expectedMode:'live',...(payment.attempt&&closed.has(payment.attempt.status)?{previousAttemptId:payment.attempt.id}:{})});
  await services.refreshPayment(request,{action:'verify',sourceKind:input.sourceKind,sourceId:input.sourceId});
 }
 return sql.begin(async tx=>{
  await workspaceLocks(tx);const p=await freshActor(tx,actor),context=await invoiceContext(tx,p,input,true),{url,attempt}=await payable(tx,input,context,undefined,undefined,p);
  const [old]=await tx`select * from cms_invoice_mail_deliveries where operation_id=${input.operationId}::uuid`;
  if(old){if(old.source_kind!==input.sourceKind||old.source_id!==input.sourceId||old.operation_id===input.operationId&&old.actor_id!==p.id)throw new CmsError('operation-conflict','Deze opdracht hoort bij een andere factuur.',409);return {ok:true,delivery:projection(old)};}
  const recipient=z.string().trim().toLowerCase().email().max(254).parse(context.recipient),id=randomUUID(),filename='Duindorp-SV-Factuur-'+context.invoice.number.replace(/[^a-zA-Z0-9._-]/g,'-')+'.pdf';
  const bytes=input.sourceKind==='donors'?await buildDonorInvoicePdf(context.invoice,{paymentUrl:url,paymentBaseUrl:env().APP_BASE_URL}):await buildSponsorInvoicePdf(context.invoice,context.agreement,{assets:await sponsorPdfAssets(),paymentUrl:url,paymentBaseUrl:env().APP_BASE_URL});
  const subject='Duindorp SV — factuur '+context.invoice.number,text='Bijgevoegd ontvang je factuur '+context.invoice.number+' van Duindorp SV.\n\nBetaal deze factuur veilig via Mollie. Inloggen in het portaal is niet nodig.\n'+url+'\n\nHeb je vragen? Neem contact op met de club.\n\nDuindorp SV';
  const html='<!doctype html><html lang="nl"><body style="font-family:Arial,sans-serif;color:#13314f"><h1>'+escape(subject)+'</h1><p>Bijgevoegd ontvang je de factuur. Je kunt deze direct betalen zonder in te loggen in het portaal.</p><p><a style="display:inline-block;background:#0957a7;color:white;padding:12px 20px;border-radius:6px" href="'+escape(url)+'">Factuur betalen via Mollie</a></p><p>Werkt de knop niet? Open <a href="'+escape(url)+'">deze betaallink</a>.</p><p>Heb je vragen? Neem contact op met de club.</p><p>Duindorp SV</p></body></html>';
  const message={to:[recipient],subject,text,html,messageId:'invoice-mail-'+id,fromAddress:env().MAIL_FROM!,replyTo:env().MAIL_FROM!,attachments:[{filename,content:Buffer.from(bytes).toString('base64')}]};
  const snapshotBytes=JSON.stringify(frozenSchema.parse({financialHash:context.financialHash,attemptId:attempt.id,paymentUrl:url,pdfHash:hash(bytes),message}));
  const [row]=await tx`insert into cms_invoice_mail_deliveries(id,operation_id,actor_id,source_kind,source_id,snapshot_bytes,snapshot_hash) values (${id}::uuid,${input.operationId}::uuid,${p.id},${input.sourceKind},${input.sourceId},${snapshotBytes},${hash(snapshotBytes)}) returning *`;
  await queue(tx,id);await donorMailStatus(tx,input,'queued');
  await tx`insert into cms_audit(id,actor_id,action,request_id,metadata) values (${randomUUID()},${p.id},'invoice-mail-queued',${input.operationId},${tx.json({deliveryId:id,sourceKind:input.sourceKind,sourceId:input.sourceId})})`;
  await tx`update cms_domain_revision set version=version+1 where id=true`;
  return {ok:true,delivery:projection(row)};
 });
}
async function queue(tx:any,id:string){await tx`insert into cms_jobs(id,operation_id,kind,payload) values (${randomUUID()},${'invoice-mail-'+id},'invoice-mail',${tx.json({deliveryId:id})}) on conflict(operation_id) do update set status='pending',attempts=0,run_at=now(),lease_owner=null,lease_until=null where cms_jobs.status in ('failed','done','cancelled')`;}
async function donorMailStatus(tx:any,input:Identity,status:'queued'|'accepted'|'failed'){
 if(input.sourceKind==='donors')await tx`update cms_sponsor_records set data=(data-'mailError')||${tx.json({mailStatus:status,...(status==='accepted'?{mailAcceptedAt:new Date().toISOString()}:{}),...(status==='failed'?{mailError:'De verzending is niet bevestigd. Controleer de eerdere verzending voordat je opnieuw verstuurt.'}:{})})}::jsonb,version=version+1,updated_at=now() where id=${input.sourceId} and kind='donorInvoices'`;
}
async function currentDelivery(tx:any,id:string){
 const [row]=await tx`select * from cms_invoice_mail_deliveries where id=${id}::uuid`;
 if(!row||['accepted','cancelled'].includes(row.status))return null;
 const data=frozen(row),input={sourceKind:row.source_kind,sourceId:row.source_id} as Identity;
 const context=await invoiceContext(tx,await actorPrincipal(row.actor_id,tx),input,true),payment=await payable(tx,input,context,data.attemptId,data.paymentUrl);
 if(context.financialHash!==data.financialHash||context.recipient.toLowerCase()!==data.message.to[0]||payment.url!==data.paymentUrl)throw new CmsError('invoice-mail-integrity','De factuur of betaallink is gewijzigd. Maak een nieuwe verzending.',409);
 if(row.first_attempt_at&&Date.now()-new Date(row.first_attempt_at).getTime()>23*3600000)throw new CmsError('invoice-mail-check','De veilige herhaaltermijn is voorbij. Controleer de eerdere verzending.',409);
 return {row,data,input,payment};
}
export async function deliverInvoiceMail(id:string){
 const sql=sqlClient();
 try{
  const initial=await sql.begin(async tx=>{await workspaceLocks(tx);return currentDelivery(tx,id);});
  if(!initial)return;
  // Fetch the authoritative provider state before offering an existing payment again.
  await processMollieWebhook(initial.payment.attempt.provider_id);
  await sql.begin(async tx=>{await workspaceLocks(tx);const current=await currentDelivery(tx,id);if(current)await tx`update cms_invoice_mail_deliveries set first_attempt_at=coalesce(first_attempt_at,now()) where id=${id}::uuid`;});
  await sql.begin(async tx=>{
   await workspaceLocks(tx);const current=await currentDelivery(tx,id);if(!current)return;
   const receipts=await sendMail(current.data.message);
   await tx`update cms_invoice_mail_deliveries set status='accepted',accepted_at=now(),error=null where id=${id}::uuid`;
   await donorMailStatus(tx,current.input,'accepted');await tx`update cms_domain_revision set version=version+1 where id=true`;
   await tx`insert into cms_audit(id,actor_id,action,request_id,metadata) values (${randomUUID()},${current.row.actor_id},'invoice-mail-accepted',${id},${tx.json({deliveryId:id,sourceKind:current.input.sourceKind,sourceId:current.input.sourceId,providerAccepted:true,providerIds:receipts})})`;
  });
 }catch(error){
  await sql.begin(async tx=>{
   await workspaceLocks(tx);const cancelled=error instanceof CmsError&&['forbidden','unauthenticated','missing','invoice-mail-status'].includes(error.code);
   const changed=await tx`update cms_invoice_mail_deliveries set status=${cancelled?'cancelled':'failed'},error=${cancelled?'Deze verzending is gestopt omdat de factuur of toegang is gewijzigd.':'De verzending is niet bevestigd. Controleer de betaalstatus en eerdere verzending voordat je opnieuw verstuurt.'} where id=${id}::uuid and status not in ('accepted','cancelled') returning source_kind,source_id`;
   if(changed[0]){await donorMailStatus(tx,{sourceKind:changed[0].source_kind,sourceId:changed[0].source_id},'failed');await tx`update cms_domain_revision set version=version+1 where id=true`;}
  });throw error;
 }
}
