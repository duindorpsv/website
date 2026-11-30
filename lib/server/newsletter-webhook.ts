import {z} from 'zod';
import {newsletterLock,newsletterEmail} from './newsletter-workspace';
import type {VerifiedResendEvent} from './resend-webhook';

/** Preserve global newsletter suppression without applying it to unrelated transactional mail. */
export async function applyNewsletterWebhook(tx:any,event:VerifiedResendEvent,id:string){
 const states:Record<string,string>={'email.delivered':'delivered','email.bounced':'suppressed','email.complained':'suppressed','email.failed':'failed','email.suppressed':'suppressed'};
 if(!states[event.type])return;
 const correlation=z.string().uuid().safeParse(event.data.tags?.newsletter_delivery);
 const [initial]=await tx`select id,email from cms_newsletter_deliveries where provider_id=${event.data.email_id} or id=${correlation.success?correlation.data:''}`;if(!initial)return;
 await newsletterLock(tx,initial.email);const contacts=await tx`select id from cms_newsletter where lower(btrim(email))=${newsletterEmail(initial.email)} for update`;
 const [row]=await tx`select * from cms_newsletter_deliveries where id=${initial.id} for update`;if(!row||row.provider_id&&row.provider_id!==event.data.email_id)return;
 const inserted=await tx`insert into cms_newsletter_events(id,provider_id,kind,occurred_at) values (${id},${event.data.email_id},${event.type},${event.created_at}) on conflict(id) do nothing returning id`;if(!inserted.length)return;
 const next=states[event.type],at=Date.parse(event.created_at),previous=row.provider_event_at?new Date(row.provider_event_at).getTime():0;
 if(next==='suppressed')for(const contact of contacts)await tx`update cms_newsletter set status='suppressed',unsubscribed_at=coalesce(unsubscribed_at,now()),version=version+1 where id=${contact.id}`;
 if(row.status==='suppressed'||at<previous&&next!=='suppressed')return;
 await tx`update cms_newsletter_deliveries set status=${next},provider_id=${event.data.email_id},provider_event_at=${event.created_at},updated_at=now() where id=${row.id}`;
}
