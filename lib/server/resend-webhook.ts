import {Webhook} from 'svix';
import {z} from 'zod';
import {sqlClient} from '../../db';
import {resendEventTypes} from '../cms/resend-status';
import {CmsError} from './errors';
import {applyNewsletterWebhook} from './newsletter-webhook';
import {applyVacancyWebhook} from './vacancy-mail';

const envelope=z.object({type:z.string().min(1).max(100)});
const eventSchema=z.object({type:z.enum(resendEventTypes),created_at:z.string().datetime({offset:true}),data:z.object({email_id:z.string().uuid(),tags:z.record(z.string().max(512)).optional()})});
export type VerifiedResendEvent=z.infer<typeof eventSchema>;
export function verifyResendWebhook(raw:string,headers:Headers,secret:string):{id:string;event:VerifiedResendEvent|null}{
 let verified:unknown;
 try{new Webhook(secret).verify(raw,{'svix-id':headers.get('svix-id')||'','svix-timestamp':headers.get('svix-timestamp')||'','svix-signature':headers.get('svix-signature')||''});verified=JSON.parse(raw);}catch{throw new CmsError('webhook-signature','Ongeldige webhookhandtekening.',400);}
 const id=z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/).parse(headers.get('svix-id'));
 const value=envelope.parse(verified);if(!resendEventTypes.includes(value.type as typeof resendEventTypes[number]))return {id,event:null};
 return {id,event:eventSchema.parse(verified)};
}
export async function resendWebhook(raw:string,headers:Headers){
 const sql=sqlClient(),[config]=await sql`select data from cms_newsletter_resources where id='newsletter-provider'`,secret=config?.data.webhookSecret||process.env.RESEND_WEBHOOK_SECRET;
 if(!secret)throw new CmsError('webhook-unconfigured','De webhook is nog niet geconfigureerd.',503);
 const {id,event}=verifyResendWebhook(raw,headers,secret);if(!event)return {ok:true};
 const operation=z.string().regex(/^[a-f0-9]{64}$/).safeParse(event.data.tags?.cms_operation);
 await sql.begin(async tx=>{
  // Persist verified events even when the sender has not committed its receipt yet.
  // Only metadata needed for correlation/status is retained; links, IPs, addresses and message bodies are discarded.
  const inserted=await tx`insert into cms_resend_events(id,provider_id,operation_hash,kind,occurred_at) values (${id},${event.data.email_id}::uuid,${operation.success?operation.data:null},${event.type},${event.created_at}) on conflict(id) do nothing returning id`;
  if(inserted.length)await tx`update cms_domain_revision set version=version+1 where id=true`;
  // Re-run the idempotent newsletter projection on a retry: an early event may
  // have arrived before its delivery became visible to this transaction.
  await applyNewsletterWebhook(tx,event,id);
  await applyVacancyWebhook(tx,event);
 });
 return {ok:true};
}
