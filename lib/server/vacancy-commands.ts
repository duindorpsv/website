import {z} from 'zod';
import {createVacancy,saveVacancy,publishVacancy,setVacancyRecruitment,archiveVacancy,updateVacancyApplication,addVacancyApplicationNote,toggleVacancyOnboarding,updateVacancyApplicationCompletion,type Vacancy,type VacancyApplication,type VacancyWorkspace} from '../cms/vacancies';
import {CmsError} from './errors';
import {vacancyCommandInput,type VacancyCommand} from './vacancy-command-input';
import {assertVacancyVersion,canAssignVacancyApplication,requireVacancyContent,requireVacancyApplication,vacancyGlobal,vacancyGrant,type VacancyContext} from './vacancy-access';
import {appendVacancyEvent,nextVacancyReference} from './vacancy-store';
import {vacancyTransaction,vacancyTransactionForActor} from './vacancy-workspace';
import {anonymizeVacancyApplication,stopVacancyApplicationMail} from './vacancy-privacy';
function vacancy(state:VacancyWorkspace,id:string){const row=state.vacancies.find(v=>v.id===id);if(!row)throw new CmsError('missing','Deze vacature is niet beschikbaar.',404);return row;}
function application(state:VacancyWorkspace,id:string){const row=state.applications.find(a=>a.id===id);if(!row)throw new CmsError('missing','Deze reactie is niet beschikbaar.',404);return row;}
function authorize(context:VacancyContext,state:VacancyWorkspace,input:VacancyCommand){
 if(input.command==='save-settings'){if(!vacancyGlobal(context.p,'vacancies'))throw new CmsError('forbidden','Alleen vacaturebeheer kan de instellingen wijzigen.',403);return;}
 if(input.command==='save-vacancy'&&!input.id){if(!vacancyGrant(context.p,'vacancies','create'))throw new CmsError('forbidden','Je kunt geen vacatures aanmaken.',403);if(['publish','schedule'].includes(input.input.action||'')&&!vacancyGrant(context.p,'vacancies','publish'))throw new CmsError('forbidden','Je hebt geen publicatierecht.',403);return;}
 if(['save-vacancy','review-vacancy','publish-vacancy','recruitment-vacancy','archive-vacancy'].includes(input.command)){const row=vacancy(state,input.id!);requireVacancyContent(context,row,input.command==='publish-vacancy'?'publish':'manage');if(input.command==='save-vacancy'&&['publish','schedule'].includes(input.input.action||''))requireVacancyContent(context,row,'publish');return;}
 const row=input.command==='toggle-onboarding'?application(state,state.onboarding.find(o=>o.id===input.id)?.applicationId||''):application(state,input.id!);
 requireVacancyApplication(context,state,row,input.command==='anonymize-application'?'privacy':'update');
}
function staff(context:VacancyContext,id:string){if(id&&!context.staff.some(s=>s.id===id))throw new CmsError('validation','Kies een actieve behandelaar met vacaturetoegang.',422);}
function assignment(context:VacancyContext,ownerId:string,backupId:string,committeeId:string,teamId:string,old?:Vacancy){
 staff(context,ownerId);staff(context,backupId);
 if(!ownerId)throw new CmsError('validation','Kies een eigenaar voor deze vacature.',422);
 if(teamId&&!context.teams.some(t=>t.id===teamId)||context.p.teamScoped&&!context.p.teams.includes(teamId))throw new CmsError('forbidden','Dit team valt buiten je toegang.',403);
 if(committeeId&&!context.committees.some(c=>c.id===committeeId))throw new CmsError('forbidden','Deze commissie valt buiten je toegang.',403);
 if(old&&!vacancyGlobal(context.p,'vacancies')&&(ownerId!==old.ownerId||backupId!==old.backupId||committeeId!==old.committeeId||teamId!==(old.teamId||'')))throw new CmsError('forbidden','Het overdragen van de vacature vereist algemeen vacaturebeheer.',403);
}
function publish(state:VacancyWorkspace,row:Vacancy,actorId:string,publishAt:string){
 if(publishAt&&!z.string().datetime({offset:true}).safeParse(publishAt).success)throw new CmsError('validation','Kies een publicatiemoment met tijdzone.',422);
 publishVacancy(state,row.id,actorId,publishAt);row.scheduledBy=publishAt&&Date.parse(publishAt)>Date.now()?actorId:'';
}
async function apply(tx:any,context:VacancyContext,state:VacancyWorkspace,input:VacancyCommand){
 const actorId=context.p.id;
 switch(input.command){
 case 'save-vacancy':{
  const data=input.input,old=input.id?structuredClone(vacancy(state,input.id)):undefined;
  if(old)assertVacancyVersion(old,input.expectedVersion);else if(input.expectedVersion!==0)throw new CmsError('vacancy-conflict','Een nieuwe vacature begint bij versie nul.',409);
  assignment(context,data.ownerId,data.backupId,data.committeeId,data.teamId||'',old);
  const row=old?saveVacancy(state,old.id,data.content,actorId,input.expectedVersion):createVacancy(state,data.content,actorId);if(!old)row.reference=await nextVacancyReference(tx,'VAC');
  row.ownerId=data.ownerId;row.backupId=data.backupId;row.committeeId=data.committeeId;row.teamId=data.teamId||'';
  if(data.action==='review')row.publication='review';
  if(data.action==='publish'||data.action==='schedule'){if(data.action==='schedule'&&(!data.publishAt||Date.parse(data.publishAt)<=Date.now()))throw new CmsError('validation','Kies een toekomstig publicatiemoment.',422);publish(state,row,actorId,data.action==='publish'?'':data.publishAt||'');}
  // Editor save+publication is one logical optimistic record change.
  const finalVersion=(old?.version||0)+1,generated=row.revisions.filter(r=>!old?.revisions.some(o=>o.id===r.id));for(const r of generated)r.version=finalVersion;if(generated.length){if(row.publication==='published')row.liveVersion=finalVersion;if(row.publication==='scheduled')row.scheduledVersion=finalVersion;}row.version=finalVersion;
  return {recordId:row.id};
 }
 case 'save-settings':{
  if((state.settingsVersion||0)!==input.expectedVersion)throw new CmsError('vacancy-conflict','De instellingen zijn elders gewijzigd. Je invoer blijft behouden.',409,{version:state.settingsVersion||0});staff(context,input.input.settings.defaultOwnerId);if(input.input.settings.defaultOwnerId&&!await canAssignVacancyApplication(tx,state,{vacancyId:'',assigneeId:input.input.settings.defaultOwnerId},input.input.settings.defaultOwnerId))throw new CmsError('vacancy-assignee','Kies een standaardbehandelaar met toegang voor algemene belangstelling.',422);state.settings=input.input.settings;return {recordId:'club'};
 }
 case 'review-vacancy':{const row=vacancy(state,input.id);assertVacancyVersion(row,input.expectedVersion);row.publication='review';row.updatedAt=new Date().toISOString();row.version++;return;}
 case 'publish-vacancy':{const row=vacancy(state,input.id);assertVacancyVersion(row,input.expectedVersion);publish(state,row,actorId,input.input.publishAt);return;}
 case 'recruitment-vacancy':{const row=vacancy(state,input.id);assertVacancyVersion(row,input.expectedVersion);setVacancyRecruitment(state,input.id,input.input.recruitment,actorId);return;}
 case 'archive-vacancy':{const row=vacancy(state,input.id);assertVacancyVersion(row,input.expectedVersion);archiveVacancy(state,input.id,actorId);row.scheduledBy='';return;}
 case 'toggle-onboarding':{const plan=state.onboarding.find(p=>p.id===input.id);assertVacancyVersion(plan?{version:plan.version||1}:undefined,input.expectedVersion);const item=plan!.items.find(i=>i.id===input.input.itemId);if(!item)throw new CmsError('missing','Deze overdrachtstaak bestaat niet.',404);if(item.done!==input.input.done){toggleVacancyOnboarding(state,input.id,input.input.itemId,actorId);item.completedAt=item.done?new Date().toISOString():'';item.assigneeId=actorId;}return;}
 default:{
  const row=application(state,input.id);assertVacancyVersion(row,input.expectedVersion);if(row.anonymizedAt&&input.command!=='anonymize-application')throw new CmsError('vacancy-erased','Dit dossier is verwijderd en kan niet meer worden gewijzigd.',410);
  if(input.command==='anonymize-application'){await anonymizeVacancyApplication(tx,state,row,actorId);return;}
  if(input.command==='withdraw-application'){if(row.status==='started')throw new CmsError('placement-active','Rond een gestarte plaatsing eerst af.',422);row.status='withdrawn';updateVacancyApplicationCompletion(state,row);row.poolConsent=false;row.poolUntil='';row.nextAction='';row.nextActionAt='';row.updatedAt=new Date().toISOString();row.version++;appendVacancyEvent(state,row.id,actorId,'privacy','Reactie ingetrokken; later contact is stopgezet.');await stopVacancyApplicationMail(tx,row.id);return;}
  if(input.command==='add-note'){addVacancyApplicationNote(state,row.id,input.input.text,actorId);return;}
  if(input.command==='update-application'){
   if(input.input.patch.assigneeId!==undefined){staff(context,input.input.patch.assigneeId);if(!await canAssignVacancyApplication(tx,state,row,input.input.patch.assigneeId))throw new CmsError('vacancy-assignee','Deze behandelaar heeft geen actuele toegang om deze reactie op te volgen.',422);}
   if(input.input.patch.vacancyId&&input.input.patch.vacancyId!==row.vacancyId){const target=vacancy(state,input.input.patch.vacancyId);if(!canTarget(context,target))throw new CmsError('forbidden','Koppel alleen een vacature binnen je toegang.',403);}
   updateVacancyApplication(state,row.id,input.input.patch,actorId,input.expectedVersion);if(input.input.patch.status==='withdrawn'){row.poolConsent=false;row.poolUntil='';row.nextAction='';row.nextActionAt='';await stopVacancyApplicationMail(tx,row.id);}if(input.input.patch.poolConsent===false){appendVacancyEvent(state,row.id,actorId,'privacy','Toestemming voor later contact ingetrokken.');await tx`update cms_jobs set status='cancelled',lease_until=null,lease_owner=null where id in (select job_id from cms_vacancy_mail_deliveries where application_id=${row.id} and kind='pool-contact') and status in ('pending','processing','failed')`;await tx`update cms_vacancy_mail_deliveries set status='cancelled',version=version+1 where application_id=${row.id} and kind='pool-contact' and status in ('draft','queued','processing','failed','uncertain')`;}
   return;
  }
 }
 }
}
function canTarget(context:VacancyContext,row:Vacancy){return (!context.p.teamScoped||!!row.teamId&&context.p.teams.includes(row.teamId))&&(vacancyGlobal(context.p,'vacancy-applications')||row.ownerId===context.p.id||row.backupId===context.p.id||!!row.committeeId&&context.committeeIds.includes(row.committeeId));}
export async function writeVacancyCommand(request:Request,value:unknown){const input=vacancyCommandInput.parse(value);return vacancyTransaction(request,input,(context,state)=>authorize(context,state,input),(tx,context,state)=>apply(tx,context,state,input));}
export async function executeVacancyCommand(userId:string,value:unknown,transaction?:any){const input=vacancyCommandInput.parse(value);return vacancyTransactionForActor(userId,input,(context,state)=>authorize(context,state,input),(tx,context,state)=>apply(tx,context,state,input),transaction);}
