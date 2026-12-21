import type {VacancyApplication,VacancyWorkspace} from '../cms/vacancies';
import {appendVacancyEvent} from './vacancy-store';
/** Managed erasure and retention use exactly the same transaction-safe scrub. */
export async function anonymizeVacancyApplication(tx:any,state:VacancyWorkspace,application:VacancyApplication,actorId:string){
 if(application.anonymizedAt)return;
 const at=new Date().toISOString();
 await tx`update cms_jobs set status='cancelled',lease_until=null,lease_owner=null,payload='{}'::jsonb,last_error=null where id in (select job_id from cms_vacancy_mail_deliveries where application_id=${application.id}) and status in ('pending','processing','failed')`;
 await tx`update cms_vacancy_mail_deliveries set recipient=null,subject=null,body=null,status=case when status in ('draft','queued','processing','failed','uncertain') then 'cancelled' else status end,error_code=null,version=version+1,updated_at=now() where application_id=${application.id}`;
 // A failed/completed job also must not retain old free-text payloads.
 await tx`update cms_jobs set payload='{}'::jsonb,last_error=null where id in (select job_id from cms_vacancy_mail_deliveries where application_id=${application.id})`;
 state.events=state.events.filter(event=>event.applicationId!==application.id);
 application.name='Verwijderde reactie';application.email='';application.phone='';application.motivation='';application.availability='';application.nextAction='';application.nextActionAt='';application.assigneeId='';application.poolConsent=false;application.poolUntil='';application.retainedUntil='';application.personId='';application.anonymizedAt=at;application.status='closed';application.updatedAt=at;application.version++;
 // Placement facts remain minimal records in the persons register. No real
 // person/profile or account is implicitly removed by erasing this application.
 appendVacancyEvent(state,application.id,actorId,'privacy','Kandidaatgegevens en interne notities verwijderd.',at);
}
export async function stopVacancyApplicationMail(tx:any,applicationId:string){
 await tx`update cms_jobs set status='cancelled',lease_until=null,lease_owner=null,last_error=null where id in (select job_id from cms_vacancy_mail_deliveries where application_id=${applicationId}) and status in ('pending','processing','failed')`;
 await tx`update cms_vacancy_mail_deliveries set status='cancelled',version=version+1,updated_at=now() where application_id=${applicationId} and status in ('draft','queued','processing','failed','uncertain')`;
}
