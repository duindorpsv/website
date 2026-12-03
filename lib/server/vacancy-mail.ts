import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {sqlClient} from '../../db';
import {vacancyIsOverdue,vacancyToday,type VacancyApplication,type VacancySettings,type VacancyWorkspace} from '../cms/vacancies';
import {vacancyReceiptTemplate,vacancyStaffTemplate} from '../cms/vacancy-mail';
import {actorPrincipal} from './permissions';
import {CmsError} from './errors';
import {MailProviderError,sendMail} from './mail';
import {env} from './env';
import {canAccessVacancyApplication,vacancyContext,type VacancyContext} from './vacancy-access';
import {appendVacancyEvent,bumpVacancyRevision,loadVacancyState} from './vacancy-store';
import {vacancyLocks} from './vacancy-workspace';
import type {VerifiedResendEvent} from './resend-webhook';

const messageId=(id:string)=>'vacancy-mail-'+id;
const inactive=(application:VacancyApplication)=>!!application.anonymizedAt||application.status==='withdrawn';
function allowMessage(application:VacancyApplication,kind:string,now=new Date()){
 if(inactive(application))throw new CmsError('vacancy-mail-closed','Deze reactie is ingetrokken of verwijderd.',409);
 if(application.caseErasedAt&&kind!=='pool-contact')throw new CmsError('vacancy-pool-purpose','Het oude dossier is gewist. Gebruik een poolbericht met actuele toestemming, of heropen bewust een nieuwe opvolging.',409);
 if(kind==='pool-contact'&&(!application.poolConsent||!application.poolUntil||Date.parse(application.poolUntil)<=now.getTime()))throw new CmsError('vacancy-pool-expired','Er is geen actuele toestemming voor later contact.',409);
}
export async function insertVacancyMail(tx:any,applicationId:string,kind:string,recipient:string,subject:string,body:string,actorId:string|null,operationKey?:string){
 const id=randomUUID(),jobId=randomUUID(),operation=operationKey||messageId(id);
 const [prior]=await tx`select id from cms_vacancy_mail_deliveries where operation_key=${operation}`;if(prior)return null;
 const [job]=await tx`insert into cms_jobs(id,operation_id,kind,payload) values (${jobId},${operation},'vacancy-mail',${tx.json({deliveryId:id})}) on conflict(operation_id) do nothing returning id`;
 if(!job)return null;
 await tx`insert into cms_vacancy_mail_deliveries(id,application_id,operation_key,kind,actor_id,recipient,subject,body,status,job_id) values (${id}::uuid,${applicationId},${operation},${kind},${actorId},${recipient},${subject},${body},'queued',${jobId})`;
 return id;
}
/** Durable local writes only: provider/configuration failures never lose a public submission. */
export async function queueVacancyReceipt(tx:any,application:VacancyApplication,settings:VacancySettings){
 const receipt=vacancyReceiptTemplate(application,settings);
 await insertVacancyMail(tx,application.id,'receipt',application.email,receipt.subject,receipt.body,null,'vacancy-receipt-'+application.id);
 if(settings.notificationEmail){const staff=vacancyStaffTemplate(application.reference,env().APP_BASE_URL);await insertVacancyMail(tx,application.id,'notification',settings.notificationEmail,staff.subject,staff.body,null,'vacancy-notification-'+application.id);}
}
export async function saveVacancyMessage(tx:any,context:VacancyContext,state:VacancyWorkspace,application:VacancyApplication,input:{deliveryId?:string;deliveryVersion?:number;kind:string;subject:string;body:string}){
 allowMessage(application,input.kind);
 if(input.deliveryId){
  const [delivery]=await tx`select * from cms_vacancy_mail_deliveries where id=${input.deliveryId}::uuid and application_id=${application.id} for update`;
  if(!delivery)throw new CmsError('missing','Het mailconcept bestaat niet meer.',404);
  if(delivery.version!==input.deliveryVersion||delivery.status!=='draft')throw new CmsError('vacancy-mail-conflict','Het mailconcept is elders gewijzigd of al verstuurd. Je invoer blijft behouden.',409);
  await tx`update cms_vacancy_mail_deliveries set kind=${input.kind},subject=${input.subject},body=${input.body},recipient=${application.email},actor_id=${context.p.id},version=version+1,updated_at=now() where id=${delivery.id}::uuid`;
 }else {const id=randomUUID();await tx`insert into cms_vacancy_mail_deliveries(id,application_id,operation_key,kind,actor_id,recipient,subject,body) values (${id}::uuid,${application.id},${messageId(id)},${input.kind},${context.p.id},${application.email},${input.subject},${input.body})`;}
 application.version++;application.updatedAt=new Date().toISOString();appendVacancyEvent(state,application.id,context.p.id,'mail','Mailconcept opgeslagen. Er is niets verstuurd.');
}
export async function queueStoredVacancyMessage(tx:any,context:VacancyContext,state:VacancyWorkspace,application:VacancyApplication,input:{deliveryId:string;deliveryVersion:number}){
 const [delivery]=await tx`select * from cms_vacancy_mail_deliveries where id=${input.deliveryId}::uuid and application_id=${application.id} for update`;
 if(!delivery)throw new CmsError('missing','Het mailconcept bestaat niet meer.',404);
 if(delivery.version!==input.deliveryVersion||delivery.status!=='draft')throw new CmsError('vacancy-mail-conflict','Het mailconcept is gewijzigd of al verstuurd. Controleer de actuele versie.',409);
 allowMessage(application,delivery.kind);
 if(delivery.recipient!==application.email||!delivery.subject||!delivery.body)throw new CmsError('vacancy-mail-draft','Sla het actuele mailconcept eerst op.',409);
 const jobId=randomUUID();await tx`insert into cms_jobs(id,operation_id,kind,payload) values (${jobId},${messageId(delivery.id)},'vacancy-mail',${tx.json({deliveryId:delivery.id})})`;
 await tx`update cms_vacancy_mail_deliveries set status='queued',job_id=${jobId},actor_id=${context.p.id},version=version+1,updated_at=now() where id=${delivery.id}::uuid`;
 application.version++;application.updatedAt=new Date().toISOString();appendVacancyEvent(state,application.id,context.p.id,'mail','E-mail in de wachtrij gezet. Aflevering wordt afzonderlijk bevestigd.');
}
async function cancelDelivery(tx:any,row:any,code:string){await tx`update cms_vacancy_mail_deliveries set status='cancelled',error_code=${code},version=version+1,updated_at=now() where id=${row.id}::uuid`;await bumpVacancyRevision(tx);}
async function currentDelivery(tx:any,deliveryId:string,workerId?:string,jobId?:string,now=new Date()){
 const [row]=await tx`select * from cms_vacancy_mail_deliveries where id=${deliveryId}::uuid for update`;
 if(!row||['draft','accepted','delivered','cancelled','uncertain'].includes(row.status))return null;
 if(jobId||workerId){const [job]=await tx`select id from cms_jobs where id=${jobId||''} and id=${row.job_id||''} and kind='vacancy-mail' and status='processing' and lease_owner=${workerId||''} and lease_until>now()`;if(!job)return null;}
 const state=await loadVacancyState(tx),application=state.applications.find(a=>a.id===row.application_id);
 if(!application||inactive(application)||!row.recipient||!row.subject||!row.body){await cancelDelivery(tx,row,'vacancy-mail-inactive');return null;}
 try{allowMessage(application,row.kind,now);}catch{await cancelDelivery(tx,row,'vacancy-pool-expired');return null;}
 if(row.actor_id){
  let context:VacancyContext;try{context=await vacancyContext(tx,await actorPrincipal(row.actor_id,tx));}catch{await cancelDelivery(tx,row,'vacancy-actor-revoked');return null;}
  const reminder=row.kind==='reminder';
  if(!canAccessVacancyApplication(context,state,application,reminder?'read':'mail')||reminder&&(application.assigneeId!==context.p.id||!state.settings.remindersEnabled||row.recipient!==context.p.email||!vacancyIsOverdue(application,now)||!row.operation_key.startsWith('vacancy-reminder:'+vacancyToday(now)+':'))){await cancelDelivery(tx,row,'vacancy-actor-revoked');return null;}
 }else if(!['receipt','notification'].includes(row.kind)){await cancelDelivery(tx,row,'vacancy-actor-missing');return null;}
 if(row.kind==='notification'?row.recipient!==state.settings.notificationEmail:row.kind!=='reminder'&&row.recipient!==application.email){await cancelDelivery(tx,row,'vacancy-recipient-changed');return null;}
 return row;
}
/** Freeze the first attempt durably, then recheck authority and lease before HTTP. */
export async function deliverVacancyMail(deliveryId:string,workerId?:string,jobId?:string,now=new Date()){
 if(!z.string().uuid().safeParse(deliveryId).success)return;
 const sql=sqlClient();
 await sql.begin(async tx=>{await vacancyLocks(tx);const row=await currentDelivery(tx,deliveryId,workerId,jobId,now);if(!row)return;
  if(row.first_attempt_at&&now.getTime()-new Date(row.first_attempt_at).getTime()>=23*3600000){await tx`update cms_vacancy_mail_deliveries set status='uncertain',error_code='vacancy-idempotency-expired',version=version+1,updated_at=now() where id=${deliveryId}::uuid`;await bumpVacancyRevision(tx);return;}
  if(!row.first_attempt_at){await tx`update cms_vacancy_mail_deliveries set first_attempt_at=${now},status='processing',version=version+1,updated_at=now() where id=${deliveryId}::uuid`;await bumpVacancyRevision(tx);}
 });
 const outcome=await sql.begin(async tx=>{await vacancyLocks(tx);const row=await currentDelivery(tx,deliveryId,workerId,jobId,now);if(!row)return null;
  try{
   const ids=await sendMail({to:[row.recipient],subject:row.subject,text:row.body,messageId:messageId(deliveryId)});
   await tx`update cms_vacancy_mail_deliveries set status='accepted',provider_id=${ids[0]},accepted_at=${now},error_code=null,version=version+1,updated_at=now() where id=${deliveryId}::uuid`;
   await bumpVacancyRevision(tx);return null;
  }catch(error){
   const code=error instanceof CmsError?error.code:'vacancy-mail-unavailable';
   await tx`update cms_vacancy_mail_deliveries set status='failed',error_code=${code},version=version+1,updated_at=now() where id=${deliveryId}::uuid`;await bumpVacancyRevision(tx);
   return error instanceof MailProviderError||error instanceof CmsError?error:new CmsError('vacancy-mail-unavailable','De e-maildienst is tijdelijk niet bereikbaar.',503);
  }
 });
 if(outcome)throw outcome;
}
export async function markVacancyMailExhausted(deliveryId:string,jobId:string){
 if(!z.string().uuid().safeParse(deliveryId).success)return;
 await sqlClient().begin(async tx=>{await vacancyLocks(tx);const changed=await tx`update cms_vacancy_mail_deliveries set status='failed',error_code='vacancy-mail-exhausted',version=version+1,updated_at=now() where id=${deliveryId}::uuid and job_id=${jobId} and status not in ('accepted','delivered','cancelled','uncertain') returning id`;if(changed.length)await bumpVacancyRevision(tx);});
}
/** Called only after Svix verification. Early events remain in cms_resend_events for DTO correlation. */
export async function applyVacancyWebhook(tx:any,event:VerifiedResendEvent){
 if(event.type!=='email.delivered')return;
 const changed=await tx`update cms_vacancy_mail_deliveries set status='delivered',delivered_at=${event.created_at},version=version+1,updated_at=now() where provider_id=${event.data.email_id} and status='accepted' returning id`;
 if(changed.length)await bumpVacancyRevision(tx);
}
