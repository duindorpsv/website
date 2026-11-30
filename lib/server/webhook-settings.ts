import {createHash} from 'node:crypto';
import {z} from 'zod';
import {sqlClient} from '../../db';
import {resendEventTypes} from '../cms/resend-status';
import {CmsError} from './errors';
import {env} from './env';
import {workspaceActor,freshActor} from './sponsor-access';
import {canManageMollieServer,readMollieConfiguration} from './mollie-settings';
import {readMollieWebhookSummary} from './mollie-webhook-status';
import {saveNewsletterResource} from './newsletter-workspace';
import type {Principal} from './permissions';

const signingSecret=z.string().regex(/^whsec_[A-Za-z0-9+/_-]{20,500}={0,2}$/).refine(value=>{
 const encoded=value.slice(6).replaceAll('-','+').replaceAll('_','/'),decoded=Buffer.from(encoded,'base64');
 return decoded.length>=16&&decoded.toString('base64').replace(/=+$/,'')===encoded.replace(/=+$/,'');
},'Gebruik de geldige signing secret uit Resend.');
const commandSchema=z.object({operationId:z.string().uuid(),action:z.literal('resend-secret'),expectedVersion:z.number().int().min(0),secret:signingSecret}).strict();
function requireManage(p:Principal){if(!canManageMollieServer(p))throw new CmsError('forbidden','Voor webhooks zijn clubbrede instellingenrechten nodig.',403);}
async function project(tx:any){
 const [provider]=await tx`select data,version from cms_newsletter_resources where id='newsletter-provider'`,[latest]=await tx`select max(received_at) as at from cms_resend_events`;
 const source=provider?.data?.webhookSecret?'backoffice':process.env.RESEND_WEBHOOK_SECRET?'environment':'none';
 const {settings}=await readMollieConfiguration(tx);
 return {resend:{configured:source!=='none',url:new URL('/api/webhooks/resend',env().APP_BASE_URL).href,events:[...resendEventTypes],lastReceivedAt:latest?.at?new Date(latest.at).toISOString():'',source,version:Number(provider?.version||0)},mollie:await readMollieWebhookSummary(tx,settings.mode)};
}
export async function readWebhookSettings(request:Request){
 const actor=await workspaceActor(request.headers);
 return sqlClient().begin('isolation level repeatable read read only',async tx=>{requireManage(await freshActor(tx,actor));return project(tx);});
}
export async function commandWebhookSettings(request:Request,value:unknown){
 const input=commandSchema.parse(value),actor=await workspaceActor(request.headers);
 const fingerprint=createHash('sha256').update(JSON.stringify({action:input.action,expectedVersion:input.expectedVersion,secret:input.secret})).digest('hex');
 return sqlClient().begin(async tx=>{
  const p=await freshActor(tx,actor);requireManage(p);
  await tx`select pg_advisory_xact_lock(hashtextextended(${input.operationId},0))`;
  requireManage(await freshActor(tx,actor));
  const [prior]=await tx`select response,actor_id from cms_operations where id=${input.operationId}`;
  if(prior){
   if(prior.actor_id!==p.id)throw new CmsError('forbidden','Deze actie is niet beschikbaar.',403);
   if(prior.response?.webhookRequest!==fingerprint)throw new CmsError('conflict','Deze actie is al voor een andere wijziging gebruikt.',409);
   return project(tx);
  }
  await tx`select pg_advisory_xact_lock(hashtextextended('newsletter-provider-setup',0))`;
  requireManage(await freshActor(tx,actor));
  const [old]=await tx`select data from cms_newsletter_resources where id='newsletter-provider' for update`;
  const version=await saveNewsletterResource(tx,'newsletter-provider','provider',{...old?.data,webhookSecret:input.secret},input.expectedVersion);
  await tx`insert into cms_audit(id,actor_id,action,record_id,request_id,metadata) values (${crypto.randomUUID()},${p.id},'resend-webhook-configure','newsletter-provider',${input.operationId},${tx.json({version})})`;
  await tx`insert into cms_operations(id,actor_id,response) values (${input.operationId},${p.id},${tx.json({webhookRequest:fingerprint})})`;
  return project(tx);
 });
}
