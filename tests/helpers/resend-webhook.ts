import {randomBytes,randomUUID} from 'node:crypto';
import type {TestContext} from 'node:test';
import {Webhook} from 'svix';
import {resendWebhook} from '../../lib/server/resend-webhook';
import {resendOperation} from '../../lib/server/resend-status';
import type {ResendEventType} from '../../lib/cms/resend-status';
/** Local integration fixture only; the caller must already enforce the local Supabase test guard. */
export async function resendWebhookFixture(t:TestContext,sql:any){
 const [previous]=await sql`select * from cms_newsletter_resources where id='newsletter-provider'`,secret='whsec_'+randomBytes(32).toString('base64'),signer=new Webhook(secret);
 await sql`insert into cms_newsletter_resources(id,kind,data) values ('newsletter-provider','provider',${sql.json({webhookSecret:secret})}) on conflict(id) do update set data=excluded.data`;
 t.after(async()=>{await sql`delete from cms_newsletter_resources where id='newsletter-provider'`;if(previous)await sql`insert into cms_newsletter_resources ${sql(previous)}`;});
 return async(type:ResendEventType,providerId:string,messageId?:string,occurredAt=new Date())=>{
  const id='msg_'+randomUUID(),now=new Date(),raw=JSON.stringify({type,created_at:occurredAt.toISOString(),data:{email_id:providerId,...(messageId?{tags:{cms_operation:resendOperation(messageId)}}:{})}});
  await resendWebhook(raw,new Headers({'svix-id':id,'svix-timestamp':String(Math.floor(now.getTime()/1000)),'svix-signature':signer.sign(id,now,raw)}));
  return id;
 };
}
