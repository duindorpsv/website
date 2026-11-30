import {createHash} from 'node:crypto';
import {z} from 'zod';
import {env} from './env';
import {projectResendStatus,type ResendDeliveryStatus,type ResendEventType} from '../cms/resend-status';
import {summarizeResendStatuses} from '../cms/resend-status';
import type {SponsorshipState} from '../cms/sponsorship-types';

export type ResendStatusIdentity={key:string;messageId?:string;providerId?:string};
export function resendOperation(messageId:string,environment=env().APP_ENV){return createHash('sha256').update(environment+'\0'+messageId).digest('hex');}
/** Only call after authorizing each requested mail's business record. Never returns provider IDs or payloads. */
export async function readResendStatuses(tx:any,identities:readonly ResendStatusIdentity[]):Promise<Map<string,ResendDeliveryStatus>>{
 const result=new Map<string,ResendDeliveryStatus>();if(!identities.length)return result;
 const environment=env().APP_ENV,prepared=identities.map(identity=>({...identity,operation:identity.messageId?resendOperation(identity.messageId,environment):undefined,provider:z.string().uuid().safeParse(identity.providerId)}));
 const operations=[...new Set(prepared.flatMap(row=>row.operation?[row.operation]:[]))],providers=[...new Set(prepared.flatMap(row=>row.provider.success?[row.provider.data]:[]))];
 if(!operations.length&&!providers.length)return result;
 const rows=await tx`select provider_id,operation_hash,kind,min(occurred_at) as first_at,max(occurred_at) as last_at from cms_resend_events where ${operations.length?tx`operation_hash in ${tx(operations)}`:tx`false`} or ${providers.length?tx`provider_id in ${tx(providers)}`:tx`false`} group by provider_id,operation_hash,kind`;
 const byOperation=new Map<string,any[]>(),byProvider=new Map<string,any[]>();
 for(const row of rows){
  if(row.operation_hash){const group=byOperation.get(row.operation_hash)||[];group.push(row);byOperation.set(row.operation_hash,group);}
  const group=byProvider.get(row.provider_id)||[];group.push(row);byProvider.set(row.provider_id,group);
 }
 for(const identity of prepared){
  // An actual provider receipt is the strongest correlation. The operation tag
  // also works when a webhook arrives before that receipt commits.
  const events=identity.provider.success?byProvider.get(identity.provider.data)||[]:identity.operation?byOperation.get(identity.operation)||[]:[];
  const status=projectResendStatus(events.flatMap((row:any)=>[{kind:row.kind as ResendEventType,occurredAt:new Date(row.first_at).toISOString()},{kind:row.kind as ResendEventType,occurredAt:new Date(row.last_at).toISOString()}]));
  if(status)result.set(identity.key,status);
 }
 return result;
}
/** Enrich response DTOs only, after business authorization; never a persistence-domain read. */
export async function enrichResendDeliveries<T extends {id:string;providerId?:string}>(tx:any,deliveries:readonly T[],prefix:string):Promise<(T&{webhook?:ResendDeliveryStatus})[]>{
 const statuses=await readResendStatuses(tx,deliveries.map(row=>({key:row.id,messageId:prefix+row.id,providerId:row.providerId})));
 return deliveries.map(row=>({...row,...(statuses.has(row.id)?{webhook:statuses.get(row.id)}:{})}));
}
/** The caller must pass a staff response whose companies are already permission-scoped. */
export async function enrichSponsorMailStatuses(tx:any,state:SponsorshipState){
 state.conceptDeliveries=await enrichResendDeliveries(tx,state.conceptDeliveries||[],'sponsor-concept-');
 state.agreementDeliveries=await enrichResendDeliveries(tx,state.agreementDeliveries||[],'sponsor-agreement-delivery-');
 if(!state.sponsors.length){state.reminderMails=[];return;}
 const scope=state.sponsors.map(row=>row.id);
 if(state.documentMails?.length){
  const rows=await tx`select d.id,d.reference_id,d.kind,(select a.metadata->'providerIds'->>0 from cms_audit a where a.action='sponsor-document-mail-accepted' and a.request_id=d.id order by a.created_at desc limit 1) as provider_id from cms_sponsor_deliveries d where d.sponsor_id in ${tx(scope)} and d.kind in ('document-proposal','document-agreement','document-signed')`;
  const statuses=await readResendStatuses(tx,rows.map((row:any)=>({key:row.id,messageId:'sponsor-document-'+row.id,providerId:row.provider_id})));
  state.documentMails=state.documentMails.map(mail=>{
   const recipients=rows.filter((row:any)=>row.reference_id===mail.referenceId&&row.kind==='document-'+mail.phase),summary=summarizeResendStatuses(recipients.map((row:any)=>statuses.get(row.id)));
   return {...mail,...(summary?{webhookSummary:summary}:{})};
  });
 }
 // Keep the latest reminder for each recipient/reference, retaining separate
 // rows so one recipient's delivered event never implies delivery to everyone.
 const reminders=await tx`select distinct on (d.reference_id,d.kind,d.user_id) d.id,d.sponsor_id,d.reference_id,d.kind,d.status,d.created_at,d.delivered_at from cms_sponsor_deliveries d where d.sponsor_id in ${tx(scope)} and d.kind in ('signature','invoice','task','renewal') order by d.reference_id,d.kind,d.user_id,d.created_at desc,d.id desc`;
 const reminderStatuses=await readResendStatuses(tx,reminders.map((row:any)=>({key:row.id,messageId:'sponsor-reminder-'+row.id})));
 state.reminderMails=reminders.map((row:any)=>({id:row.id,sponsorId:row.sponsor_id,referenceId:row.reference_id,kind:row.kind,status:row.status,createdAt:new Date(row.created_at).toISOString(),acceptedAt:row.delivered_at?new Date(row.delivered_at).toISOString():'',...(reminderStatuses.has(row.id)?{webhook:reminderStatuses.get(row.id)}:{})}));
}
