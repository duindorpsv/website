import {createHash} from 'node:crypto';
import {z} from 'zod';
import {sqlClient} from '../../db';
import {validatedInvoicePaymentUrl} from '../cms/invoice-payment-link';
import {invoiceContext} from './invoice-mail';
import {readInvoicePaymentLink,invalidInvoicePaymentLink} from './mollie-invoice-links';
import {createAuthorizedInvoicePayment,processMollieWebhook,type MolliePaymentRuntime} from './mollie-payments';
import {safeMollieAttempt,hasMollieSourceReview} from './mollie-webhook-status';
import {readMollieConfiguration,resolveMollieServerRoute} from './mollie-settings';
import {sourceStream} from './mollie-payment-core';
import {actorPrincipal,verifyOrigin} from './permissions';
import {workspaceLocks,workspaceRate,trustedAddress} from './sponsor-access';
import {CmsError} from './errors';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const terminal=new Set(['failed','canceled','expired']);
async function entryContext(tx:any,token:string){
 const link=await readInvoicePaymentLink(tx,token),input={sourceKind:link.source_kind as 'sponsors'|'donors',sourceId:link.source_id};
 try{
  const principal=await actorPrincipal(link.created_by,tx),context=await invoiceContext(tx,principal,input);
  if(context.financialHash!==link.financial_hash)throw invalidInvoicePaymentLink();
  return {link,input,principal,...context};
 }catch(error){if(error instanceof z.ZodError||error instanceof CmsError&&[401,403,404,409].includes(error.status))throw invalidInvoicePaymentLink();throw error;}
}
type Context=Awaited<ReturnType<typeof entryContext>>;
async function paymentState(tx:any,context:Context){
 const [row]=await tx`select * from cms_mollie_payment_attempts where source_kind=${context.input.sourceKind} and source_id=${context.input.sourceId} and snapshot_bytes::jsonb->>'mode'='live' order by created_at desc,id desc limit 1`;
 const attempt=row?safeMollieAttempt(row):null,status=attempt?.status||'';
 const blocked=(reason:string)=>({row,status,canPay:false,reason});
 if(context.invoice.status==='paid')return blocked('Deze factuur is al betaald. Je hoeft niets meer te doen.');
 if(context.invoice.status!=='open')return blocked('Deze factuur staat niet meer open. Neem bij vragen contact op met de club.');
 if(await hasMollieSourceReview(tx,context.input.sourceKind,context.input.sourceId,'live'))return blocked('De club moet deze betaling eerst controleren. Start geen nieuwe betaling.');
 try{
  const config=await readMollieConfiguration(tx);
  if(config.settings.mode!=='live'||!config.settings.environments.live.paymentsEnabled)return blocked('Online betalen is tijdelijk niet beschikbaar. Neem contact op met de club.');
  const route=await resolveMollieServerRoute(sourceStream(context.input.sourceKind),'live',tx);
  if(row){
   const frozen=JSON.parse(row.snapshot_bytes);
   if(frozen.source.kind!==context.input.sourceKind||frozen.source.id!==context.input.sourceId||frozen.source.number!==context.invoice.number||frozen.source.amountCents!==context.invoice.totalCents)throw invalidInvoicePaymentLink();
   if(row.error_code)return blocked('De club moet deze betaling eerst controleren. Start geen nieuwe betaling.');
   if(['prepared','uncertain','review'].includes(status))return blocked('De club moet deze betaling eerst controleren. Start geen nieuwe betaling.');
   if(['pending','authorized','paid'].includes(status))return blocked('Je betaling wordt verwerkt. Wacht op de bevestiging voordat je opnieuw betaalt.');
   if(status==='open'&&(frozen.profileId!==route.route.profile?.id||frozen.expectedBalanceId!==(route.route.balance?.id||'')||frozen.organizationId!==route.credential.binding.organizationId||frozen.credentialBindingId!==route.credential.binding.id))return blocked('De betaalverbinding is gewijzigd. Neem contact op met de club.');
  }
  return {row,status,canPay:!row||status==='open'||terminal.has(status),reason:terminal.has(status)?'De vorige betaalpoging is afgesloten. Je kunt veilig een nieuwe betaalpoging starten.':'Betaal deze factuur veilig via Mollie. Inloggen is niet nodig.'};
 }catch(error){if(error instanceof CmsError&&error.code!=='invoice-payment-link-invalid')return blocked('Online betalen is tijdelijk niet beschikbaar. Neem contact op met de club.');throw error;}
}
async function rate(request:Request){
 const token=request.headers.get('x-invoice-payment-link')||'';
 await workspaceRate('invoice-payment-ip:'+digest(trustedAddress(request)||'untrusted'),120,60);
 await workspaceRate('invoice-payment-link:'+digest(token),30,60);
 return token;
}
/** A scanner can only read a small projection, never contact Mollie or create a payment. */
export async function readPublicInvoicePayment(request:Request){
 const token=await rate(request);
 return sqlClient().begin(async tx=>{
  await tx`set transaction isolation level repeatable read read only`;
  const context=await entryContext(tx,token),payment=await paymentState(tx,context);
  return {ok:true,invoice:{number:context.invoice.number,totalCents:context.invoice.totalCents,status:context.invoice.status as 'open'|'paid'|'cancelled'},payment:{status:payment.status,canPay:payment.canPay,reason:payment.reason}};
 });
}
function payable(context:Context,state:Awaited<ReturnType<typeof paymentState>>){
 if(context.invoice.status==='paid')throw new CmsError('invoice-payment-paid','Deze factuur is al betaald.',409);
 if(!state.canPay)throw new CmsError('invoice-payment-unavailable',state.reason,409);
}
/** Stable across concurrent clicks: every closed predecessor has one next intent per issuer link. */
export function invoicePaymentOperationId(linkId:string,previousId:string){
 const h=digest('invoice-payment-entry-v1\0'+linkId+'\0'+previousId);
 return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
}
export async function startPublicInvoicePayment(request:Request,value:unknown,runtime:Partial<MolliePaymentRuntime>={}){
 verifyOrigin(request);z.object({action:z.literal('pay')}).strict().parse(value);
 const token=await rate(request),sql=sqlClient();
 const before=await sql.begin(async tx=>{await workspaceLocks(tx);const context=await entryContext(tx,token),state=await paymentState(tx,context);payable(context,state);return state.row;});
 // Always retrieve a known provider record before reusing or replacing checkout.
 if(before?.provider_id)await processMollieWebhook(before.provider_id);
 const current=await sql.begin(async tx=>{await workspaceLocks(tx);const context=await entryContext(tx,token),state=await paymentState(tx,context);payable(context,state);return {context,state};});
 if(current.state.status==='open')return {ok:true,checkoutUrl:validatedInvoicePaymentUrl(current.state.row.checkout_url)!};
 const previous=current.state.row,operationId=invoicePaymentOperationId(current.context.link.id,previous?.id||'initial');
 const created=await createAuthorizedInvoicePayment({operationId,...current.context.input,expectedMode:'live',...(previous?{previousAttemptId:previous.id}:{})},async tx=>{
  const context=await entryContext(tx,token);
  if(context.invoice.status!=='open')throw new CmsError(context.invoice.status==='paid'?'invoice-payment-paid':'invoice-payment-unavailable','Deze factuur staat niet meer open.',409);
  return context.principal;
 },runtime);
 if(!created.providerId)throw new CmsError('invoice-payment-unavailable','De betaalpoging moet eerst worden gecontroleerd. Probeer het later opnieuw.',409);
 await processMollieWebhook(created.providerId);
 return sql.begin(async tx=>{await workspaceLocks(tx);const context=await entryContext(tx,token),state=await paymentState(tx,context);payable(context,state);if(state.status!=='open'||state.row.id!==created.id)throw new CmsError('invoice-payment-unavailable','De betaalstatus is gewijzigd. Open de factuur opnieuw.',409);return {ok:true,checkoutUrl:validatedInvoicePaymentUrl(state.row.checkout_url)!};});
}
