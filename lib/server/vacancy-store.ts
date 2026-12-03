import {randomUUID} from 'node:crypto';
import {sqlClient} from '../../db';
import {emptyVacancyWorkspace,emptyVacancy,vacancyContent,getPublicVacancies,vacancyIsOverdue,type ApplicationEvent,type Vacancy,type VacancyApplication,type VacancyWorkspace} from '../cms/vacancies';
import {CmsError} from './errors';
import {has} from './permissions';
import {readResendStatuses} from './resend-status';
import {activityAuthorization} from './planning';
import {canAccessVacancyApplication,canManageVacancyRecord,canReadVacancyRecord,canPublishVacancyRecord,vacancyGlobal,vacancyGrant,vacancyTeam,vacancyHash,vacancyScopeHash,type VacancyContext} from './vacancy-access';

export async function loadVacancyState(tx:any):Promise<VacancyWorkspace>{
 const state=emptyVacancyWorkspace();
 const vacancies=await tx`select data,version from cms_vacancies order by updated_at desc,id`;
 const applications=await tx`select data,version from cms_vacancy_applications order by created_at desc,id`;
 const events=await tx`select data from cms_vacancy_application_events order by created_at desc,id`;
 const onboarding=await tx`select data,version from cms_vacancy_onboarding order by id`;
 const [settings]=await tx`select data,version from cms_vacancy_settings where id='club'`;
 const [revision]=await tx`select version from cms_vacancy_revision where id='club'`;
 state.vacancies=vacancies.map((r:any)=>({...r.data,version:r.version}));state.applications=applications.map((r:any)=>({...r.data,version:r.version}));state.events=events.map((r:any)=>r.data);state.onboarding=onboarding.map((r:any)=>({...r.data,version:r.version}));
 state.settings={...state.settings,...settings?.data};state.settingsVersion=settings?.version||0;state.version=revision?.version||0;state.revision=String(state.version);return state;
}
export function prepareVacancyDomain(state:VacancyWorkspace,context:VacancyContext){state.staff=context.staff;state.access={createUserIds:[context.p.id],manageUserIds:[context.p.id],publishUserIds:[context.p.id],applicationUserIds:[context.p.id]};return state;}
export function appendVacancyEvent(state:VacancyWorkspace,applicationId:string,actorId:string,kind:ApplicationEvent['kind'],text:string,at=new Date().toISOString()){
 state.events.unshift({id:randomUUID(),applicationId,actorId,kind,text,at});
}
export async function nextVacancyReference(tx:any,kind:'VAC'|'REA',now=new Date()){
 const year=Number(new Intl.DateTimeFormat('en',{year:'numeric',timeZone:'Europe/Amsterdam'}).format(now));
 const [row]=await tx`insert into cms_vacancy_counters(kind,year,value) values (${kind},${year},1) on conflict(kind,year) do update set value=cms_vacancy_counters.value+1 returning value`;
 return `${kind}-${year}-${String(row.value).padStart(4,'0')}`;
}
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
/** Persist only changed records; record versions are independent of stream revision. */
export async function persistVacancyState(tx:any,before:VacancyWorkspace,after:VacancyWorkspace,actorId:string){
 for(const row of after.vacancies){
  const old=before.vacancies.find(v=>v.id===row.id);if(same(old,row))continue;
  if(old&&row.version!==old.version+1)throw new CmsError('vacancy-version','De vacatureversie is ongeldig.',409);
  if(!old)await tx`insert into cms_vacancies(id,reference,slug,data,version) values (${row.id},${row.reference},${row.slug},${tx.json(row as any)},${row.version})`;
  else{const updated=await tx`update cms_vacancies set slug=${row.slug},data=${tx.json(row as any)},version=${row.version},updated_at=now() where id=${row.id} and version=${old.version} returning id`;if(!updated.length)throw new CmsError('vacancy-conflict','De vacature is elders gewijzigd. Je invoer blijft behouden.',409);}
  for(const revision of row.revisions.filter(r=>!old?.revisions.some(previous=>previous.id===r.id)))await tx`insert into cms_vacancy_publications(id,vacancy_id,version,snapshot,actor_id,effective_at) values (${revision.id}::uuid,${row.id},${revision.version},${tx.json(revision.content as any)},${actorId},${row.publishAt||revision.at})`;
 }
 for(const row of after.applications){const old=before.applications.find(a=>a.id===row.id);if(same(old,row))continue;if(!old)throw new CmsError('vacancy-application-insert','Gebruik het openbare ontvangstproces voor nieuwe reacties.',422);if(row.version!==old.version+1)throw new CmsError('vacancy-version','De reactieversie is ongeldig.',409);
  const updated=await tx`update cms_vacancy_applications set vacancy_id=${row.vacancyId||null},data=${tx.json(row as any)},version=${row.version},updated_at=now() where id=${row.id} and version=${old.version} returning id`;if(!updated.length)throw new CmsError('vacancy-conflict','De reactie is elders gewijzigd. Je invoer blijft behouden.',409);
 }
 for(const event of after.events.filter(e=>!before.events.some(old=>old.id===e.id)))await tx`insert into cms_vacancy_application_events(id,application_id,data) values (${event.id}::uuid,${event.applicationId},${tx.json(event as any)})`;
 const erasedEvents=before.events.filter(e=>!after.events.some(row=>row.id===e.id));for(const event of erasedEvents)await tx`delete from cms_vacancy_application_events where id=${event.id}::uuid`;
 for(const row of after.onboarding){const old=before.onboarding.find(o=>o.id===row.id);if(same(old,row))continue;const version=old?(old.version||1)+1:1;row.version=version;
  if(!old)await tx`insert into cms_vacancy_onboarding(id,application_id,data,version) values (${row.id},${row.applicationId},${tx.json(row as any)},${version})`;
  else await tx`update cms_vacancy_onboarding set data=${tx.json(row as any)},version=${version} where id=${row.id} and version=${old.version||1}`;
 }
 if(!same(before.settings,after.settings)){const version=(before.settingsVersion||0)+1;await tx`insert into cms_vacancy_settings(id,data,version) values ('club',${tx.json(after.settings as any)},${version}) on conflict(id) do update set data=excluded.data,version=excluded.version`;after.settingsVersion=version;}
 await bumpVacancyRevision(tx);
}
export async function bumpVacancyRevision(tx:any){const [row]=await tx`insert into cms_vacancy_revision(id,version) values ('club',1) on conflict(id) do update set version=cms_vacancy_revision.version+1,updated_at=now() returning version`;return String(row.version);}
export async function vacancyRevision(tx:any=sqlClient()){const [row]=await tx`select version from cms_vacancy_revision where id='club'`;return String(row?.version||0);}
export async function publicVacancies(transaction?:any,now:Date|string=new Date()){
 const tx=transaction||sqlClient();const rows=await tx`select data,version from cms_vacancies where data->>'publication'<>'archived' and data->'live' is not null`;
 const state=emptyVacancyWorkspace();state.vacancies=rows.map((r:any)=>({...r.data,version:r.version}));const [settings]=await tx`select data from cms_vacancy_settings where id='club'`;state.settings={...state.settings,...settings?.data};
 return {vacancies:getPublicVacancies(state,now),privacy:{replyDays:state.settings.replyDays,retentionDays:state.settings.retentionDays,poolDays:state.settings.poolDays}};
}
export type VacancyProjectionOptions={page?:number;pageSize?:number;applicationId?:string;includeApplicationId?:string;query?:string;status?:string;vacancyId?:string;assigneeId?:string;pool?:boolean};
export async function projectVacancyWorkspace(tx:any,context:VacancyContext,state:VacancyWorkspace,options:VacancyProjectionOptions={}){
 const p=context.p,canCandidates=vacancyGrant(p,'vacancy-applications','read')||vacancyGlobal(p,'vacancy-applications'),settings=vacancyGlobal(p,'vacancies');
 const applications=state.applications.filter(a=>canAccessVacancyApplication(context,state,a,'read'));
 const applicationVacancyIds=new Set(applications.map(a=>a.vacancyId));
 const vacancies=state.vacancies.filter(v=>canReadVacancyRecord(context,v)||applicationVacancyIds.has(v.id));
 const projectedVacancies=vacancies.map(v=>{if(canReadVacancyRecord(context,v))return v;const content=vacancyContent(v.live||applications.find(a=>a.vacancyId===v.id)?.vacancySnapshot||emptyVacancy());return {...content,id:v.id,reference:v.reference,publication:v.publication==='archived'?'archived' as const:v.live?'published' as const:'draft' as const,recruitment:v.recruitment,ownerId:v.ownerId,backupId:v.backupId,committeeId:v.committeeId,teamId:v.teamId||'',filled:v.filled,version:v.version,createdAt:v.createdAt,updatedAt:v.updatedAt,publishAt:'',live:v.live?structuredClone(v.live):null,liveVersion:v.liveVersion,scheduled:null,scheduledVersion:0,revisions:[]};});
 const planningScopes=p.teamScoped?p.teams.map(teamId=>({teamId})):[{}];const canPlan=planningScopes.some(scope=>has(p,'pages','read',scope)&&(has(p,'pages','create',scope)||has(p,'pages','update',scope)));
 const capabilities={create:vacancyGrant(p,'vacancies','create'),manage:vacancyGlobal(p,'vacancies'),publish:vacancyGrant(p,'vacancies','publish'),applications:canCandidates,candidates:canCandidates,settings,planning:canPlan,placement:!p.teamScoped&&(has(p,'directory','create')||has(p,'directory','manage')),mail:vacancyGrant(p,'vacancy-applications','mail')||vacancyGlobal(p,'vacancy-applications'),privacy:vacancyGrant(p,'vacancy-applications','privacy')||vacancyGlobal(p,'vacancy-applications')};
 const recordAbilities:Record<string,{manage:boolean;publish:boolean;applications:boolean;planning:boolean;placement:boolean;mail:boolean;anonymize:boolean}>={};
 for(const vacancy of vacancies){const manage=canManageVacancyRecord(context,vacancy);recordAbilities[vacancy.id]={manage,publish:canPublishVacancyRecord(context,vacancy),applications:vacancyTeam(context,vacancy)&&canCandidates,planning:false,placement:false,mail:false,anonymize:false};}
 const query=options.query?.trim().toLocaleLowerCase('nl');let matching=applications.filter(a=>(!options.status||a.status===options.status)&&(!options.vacancyId||(options.vacancyId==='general'?!a.vacancyId:a.vacancyId===options.vacancyId))&&(!options.assigneeId||(options.assigneeId==='unassigned'?!a.assigneeId:a.assigneeId===options.assigneeId))&&(!options.pool||a.poolConsent&&!!a.poolUntil&&Date.parse(a.poolUntil)>Date.now())&&(!query||[a.name,a.email,a.reference,a.vacancyTitle].join(' ').toLocaleLowerCase('nl').includes(query)));
 const pageSize=Number.isFinite(options.pageSize)?Math.min(200,Math.max(1,Math.floor(options.pageSize||100))):100,page=Number.isFinite(options.page)?Math.min(1000000,Math.max(1,Math.floor(options.page||1))):1,total=matching.length;matching=matching.slice((page-1)*pageSize,page*pageSize);const includeApplicationId=options.includeApplicationId||options.applicationId;if(includeApplicationId&&!matching.some(a=>a.id===includeApplicationId)){const included=applications.find(a=>a.id===includeApplicationId);if(included)matching=[...matching,included];}const ids=matching.map(a=>a.id);
 const canPlanApplication=(application:VacancyApplication)=>{const vacancy=state.vacancies.find(v=>v.id===application.vacancyId),scope={teamId:vacancy?.teamId||''};return canAccessVacancyApplication(context,state,application,'update')&&has(p,'pages','read',scope)&&has(p,'pages',application.meeting?.activityId?'update':'create',scope);};
 for(const application of matching){const update=canAccessVacancyApplication(context,state,application,'update'),planning=canPlanApplication(application);recordAbilities[application.id]={manage:update,publish:false,applications:update,planning,placement:update&&capabilities.placement,mail:canAccessVacancyApplication(context,state,application,'mail'),anonymize:canAccessVacancyApplication(context,state,application,'privacy')};}
 const allApplicationIds=applications.map(a=>a.id);const mailVersions=allApplicationIds.length?await tx`select id,status,version,provider_id from cms_vacancy_mail_deliveries where application_id in ${tx(allApplicationIds)} order by id`:[];
 const webhookStatuses=await readResendStatuses(tx,mailVersions.map((d:any)=>({key:d.id,messageId:'vacancy-mail-'+d.id,providerId:d.provider_id})));
 const deliveries=ids.length?(await tx`select id,application_id,kind,subject,body,status,created_at,accepted_at,delivered_at,error_code,version from cms_vacancy_mail_deliveries where application_id in ${tx(ids)} order by created_at desc limit 2000`).map((d:any)=>({id:d.id,applicationId:d.application_id,kind:d.kind,subject:d.subject||'',body:d.body||'',status:d.status,createdAt:new Date(d.created_at).toISOString(),...(d.accepted_at?{acceptedAt:new Date(d.accepted_at).toISOString()}:{}),...(d.delivered_at?{deliveredAt:new Date(d.delivered_at).toISOString()}:{}),...(d.error_code?{errorCode:d.error_code}:{}),version:d.version,...(webhookStatuses.has(d.id)?{webhook:webhookStatuses.get(d.id)}:{})})):[];
 const meetingIds=capabilities.planning?applications.filter(canPlanApplication).flatMap(a=>a.meeting?.activityId?[a.meeting.activityId]:[]):[];
 const allMeetings=meetingIds.length?(await tx`select id,version,draft,status from cms_records where id in ${tx(meetingIds)} and module='activities' and deleted_at is null order by id`).filter((r:any)=>{try{activityAuthorization(p,'read',r.draft);return true;}catch{return false;}}).map((r:any)=>({applicationId:applications.find(a=>a.meeting?.activityId===r.id)!.id,activityId:r.id,version:r.version,date:r.draft.date,startTime:r.draft.startTime,endTime:r.draft.endTime,status:r.draft.status,public:r.draft.public,published:r.status==='published'})):[];
 const meetings=allMeetings.filter((m:any)=>ids.includes(m.applicationId));for(const application of matching)if(application.meeting?.activityId&&!allMeetings.some((m:any)=>m.activityId===application.meeting!.activityId))recordAbilities[application.id].planning=false;
 const active=(a:VacancyApplication)=>!['started','closed','withdrawn','no-match'].includes(a.status);const summary={newApplications:applications.filter(a=>a.status==='new').length,overdueApplications:applications.filter(a=>vacancyIsOverdue(a)).length,unassignedInterest:applications.filter(a=>a.kind==='interest'&&!a.assigneeId&&active(a)).length,openVacancies:getPublicVacancies({...state,vacancies}).filter(v=>v.canApply).length};
 const revision=vacancyHash({scope:vacancyScopeHash(context),summary,meetings:allMeetings.map((m:any)=>[m.activityId,m.version]),vacancies:vacancies.map(v=>[v.id,v.version]),applications:applications.map(a=>[a.id,a.version]),onboarding:state.onboarding.filter(o=>allApplicationIds.includes(o.applicationId)).map(o=>[o.id,o.version||1]),settingsVersion:state.settingsVersion||0,staff:context.staff,mail:mailVersions.map((d:any)=>[d.id,d.version,d.status,webhookStatuses.get(d.id)||null])});
 return {schemaVersion:1 as const,summary,version:Number.parseInt(revision.slice(0,12),16),revision,settingsVersion:state.settingsVersion||0,actorId:p.id,capabilities,recordAbilities,staff:context.staff,teams:context.teams,people:capabilities.placement?context.people:[],committees:context.committees,meetings,vacancies:projectedVacancies.slice(0,1000),applications:matching,events:state.events.filter(e=>ids.includes(e.applicationId)),onboarding:state.onboarding.filter(o=>ids.includes(o.applicationId)),deliveries,settings:state.settings,access:{createUserIds:capabilities.create?[p.id]:[],manageUserIds:capabilities.manage?[p.id]:[],publishUserIds:capabilities.publish?[p.id]:[],applicationUserIds:vacancyGlobal(p,'vacancy-applications')?[p.id]:[]},pagination:{page,pageSize,total,pages:Math.ceil(total/pageSize)}};
}
