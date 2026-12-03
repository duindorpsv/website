import {randomUUID} from 'node:crypto';
import {sqlClient} from '../../db';
import {vacancyToday,vacancyIsOverdue,updateVacancyApplicationCompletion} from '../cms/vacancies';
import {vacancyStaffTemplate} from '../cms/vacancy-mail';
import {actorPrincipal} from './permissions';
import {canAccessVacancyApplication,requireVacancyContent,vacancyContext} from './vacancy-access';
import {appendVacancyEvent,loadVacancyState,persistVacancyState} from './vacancy-store';
import {anonymizeVacancyApplication} from './vacancy-privacy';
import {insertVacancyMail} from './vacancy-mail';
import {vacancyLocks} from './vacancy-workspace';
import {env} from './env';

/** One transactional maintenance pass, shared by every worker instance. No network calls. */
export async function maintainVacancies(now=new Date(),transaction?:any){
 const run=async(tx:any)=>{
  await vacancyLocks(tx);const state=await loadVacancyState(tx),before=structuredClone(state),at=now.toISOString();
  for(const vacancy of state.vacancies){
   if(!vacancy.scheduled||!vacancy.publishAt||Date.parse(vacancy.publishAt)>now.getTime()||vacancy.publication==='archived')continue;
   let allowed=false;
   if(vacancy.scheduledBy)try{const context=await vacancyContext(tx,await actorPrincipal(vacancy.scheduledBy,tx));requireVacancyContent(context,vacancy,'publish');allowed=true;}catch{/* The due snapshot never inherits a system account's rights. */}
   allowed=allowed&&vacancy.scheduled.positions>=vacancy.filled&&(!vacancy.scheduled.closesAt||vacancy.scheduled.closesAt>=vacancyToday(now));
   if(allowed){vacancy.live=structuredClone(vacancy.scheduled);vacancy.liveVersion=vacancy.scheduledVersion;vacancy.publication='published';}
   else vacancy.publication=vacancy.live?'published':'review';
   vacancy.scheduled=null;vacancy.scheduledVersion=0;vacancy.scheduledBy='';vacancy.publishAt='';vacancy.updatedAt=at;vacancy.version++;
   await tx`insert into cms_audit(id,actor_id,action,record_id,request_id,metadata) values (${randomUUID()},null,${allowed?'vacancy-scheduled-published':'vacancy-scheduled-revoked'},${vacancy.id},${randomUUID()},${tx.json({liveVersion:vacancy.liveVersion})})`;
  }
  for(const application of state.applications){
   if(application.anonymizedAt)continue;
   if(!application.caseErasedAt){const original=JSON.stringify(application);updateVacancyApplicationCompletion(state,application,now);if(JSON.stringify(application)!==original){application.version++;application.updatedAt=at;}}
   if(application.poolConsent&&(!application.poolUntil||Date.parse(application.poolUntil)<=now.getTime())){
    application.poolConsent=false;application.poolUntil='';application.updatedAt=at;application.version++;
    appendVacancyEvent(state,application.id,'system','privacy','De afzonderlijke toestemming voor later contact is verlopen.',at);
    await tx`update cms_jobs set status='cancelled',lease_owner=null,lease_until=null where id in (select job_id from cms_vacancy_mail_deliveries where application_id=${application.id} and kind='pool-contact') and status in ('pending','processing','failed')`;
    await tx`update cms_vacancy_mail_deliveries set status='cancelled',version=version+1,updated_at=now() where application_id=${application.id} and kind='pool-contact' and status in ('draft','queued','processing','failed','uncertain')`;
   }
   const terminal=['closed','withdrawn','no-match','started'].includes(application.status);
   if(terminal&&application.retainedUntil&&Date.parse(application.retainedUntil)<=now.getTime()){
    // A pool opt-in only retains the minimum contact record. Case text, notes,
    // delivery bodies and background payloads follow the case retention date.
    const pool=application.poolConsent&&Date.parse(application.poolUntil)>now.getTime()?{name:application.name,email:application.email,poolUntil:application.poolUntil}:null;
    const oldVersion=before.applications.find(row=>row.id===application.id)!.version;
    await anonymizeVacancyApplication(tx,state,application,'system');
    if(pool){application.name=pool.name;application.email=pool.email;application.poolConsent=true;application.poolUntil=pool.poolUntil;application.retainedUntil=pool.poolUntil;application.caseErasedAt=at;application.anonymizedAt='';application.kind='interest';application.vacancyId='';application.vacancyTitle='Belangstelling voor een andere rol';appendVacancyEvent(state,application.id,'system','privacy','Dossier gewist; alleen naam en e-mailadres bewaard voor de afzonderlijke belangstellendenpool.',at);}
    application.version=oldVersion+1;
   }
   if(application.version!==(before.applications.find(row=>row.id===application.id)?.version||application.version))application.version=before.applications.find(row=>row.id===application.id)!.version+1;
  }
  if(state.settings.remindersEnabled){
   for(const application of state.applications){
    if(application.anonymizedAt||!application.assigneeId||!vacancyIsOverdue(application,now))continue;
    try{
     const context=await vacancyContext(tx,await actorPrincipal(application.assigneeId,tx));if(!canAccessVacancyApplication(context,state,application,'read'))continue;
     const rendered=vacancyStaffTemplate(application.reference,env().APP_BASE_URL,true);
     await insertVacancyMail(tx,application.id,'reminder',context.p.email,rendered.subject,rendered.body,context.p.id,`vacancy-reminder:${vacancyToday(now)}:${application.id}:${context.p.id}`);
    }catch{/* No reminder for an account whose access has been removed. */}
   }
  }
  // Recover a worker killed during its last lease without opening a new send.
  const exhausted=await tx`update cms_jobs set status='failed',lease_owner=null,lease_until=null,last_error='vacancy-mail-exhausted' where kind='vacancy-mail' and status='processing' and lease_until<now() and attempts>=max_attempts returning id`;
  if(exhausted.length)await tx`update cms_vacancy_mail_deliveries set status='failed',error_code='vacancy-mail-exhausted',version=version+1,updated_at=now() where job_id in ${tx(exhausted.map((j:any)=>j.id))} and status not in ('accepted','delivered','cancelled','uncertain')`;
  await persistVacancyState(tx,before,state,'system');
 };
 return transaction?run(transaction):sqlClient().begin(run);
}
