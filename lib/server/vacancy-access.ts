import {createHash} from 'node:crypto';
import type {Principal} from './permissions';
import {has,actorPrincipal} from './permissions';
import {explicitPersonalBoardRoles,grantsWithPersonalBoardRole} from './personal-board-role';
import {CmsError} from './errors';
import {withVacancyBoardGrants} from './vacancy-role-grants';
import type {Vacancy,VacancyApplication,VacancyStaff,VacancyWorkspace} from '../cms/vacancies';

export type VacancyContext={p:Principal;personId:string;committeeIds:string[];staff:VacancyStaff[];teams:{id:string;name:string}[];people:{id:string;name:string}[];committees:{id:string;name:string}[]};
export const vacancyHash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const vacancyGrant=(p:Principal,module:string,action:string)=>p.grants.some(g=>(g.module===module||g.module==='*')&&(g.action===action||g.action==='*'));
export const vacancyGlobal=(p:Principal,module:string)=>!p.teamScoped&&vacancyGrant(p,module,'manage');
export function vacancyTeam(context:VacancyContext,vacancy?:Pick<Vacancy,'teamId'>){return !context.p.teamScoped||!!vacancy?.teamId&&context.p.teams.includes(vacancy.teamId);}
export function canManageVacancyRecord(context:VacancyContext,vacancy:Vacancy){
 if(!vacancyTeam(context,vacancy))return false;
 return vacancyGlobal(context.p,'vacancies')||vacancyGrant(context.p,'vacancies','update')&&(vacancy.ownerId===context.p.id||vacancy.backupId===context.p.id||!!vacancy.committeeId&&context.committeeIds.includes(vacancy.committeeId));
}
export function canReadVacancyRecord(context:VacancyContext,vacancy:Vacancy){const committeeScoped=explicitPersonalBoardRoles(context.p.grants).includes('committee')&&!vacancyGlobal(context.p,'vacancies');const involved=vacancy.ownerId===context.p.id||vacancy.backupId===context.p.id||!!vacancy.committeeId&&context.committeeIds.includes(vacancy.committeeId);return vacancyTeam(context,vacancy)&&(!committeeScoped||involved)&&(vacancyGrant(context.p,'vacancies','read')||canManageVacancyRecord(context,vacancy));}
export function canPublishVacancyRecord(context:VacancyContext,vacancy:Vacancy){return canReadVacancyRecord(context,vacancy)&&vacancyGrant(context.p,'vacancies','publish');}
export function canAccessVacancyApplication(context:VacancyContext,state:VacancyWorkspace,application:Pick<VacancyApplication,'vacancyId'|'assigneeId'>,action='read'){
 const vacancy=state.vacancies.find(v=>v.id===application.vacancyId);
 if(!vacancyTeam(context,vacancy))return false;
 if(vacancyGlobal(context.p,'vacancy-applications'))return true;
 const granted=vacancyGrant(context.p,'vacancy-applications',action);
 const involved=application.assigneeId===context.p.id||!!vacancy&&(vacancy.ownerId===context.p.id||vacancy.backupId===context.p.id||!!vacancy.committeeId&&context.committeeIds.includes(vacancy.committeeId));
 return granted&&involved;
}
export function requireVacancyContent(context:VacancyContext,vacancy:Vacancy,action:'manage'|'publish'='manage'){
 if(action==='publish'?!canPublishVacancyRecord(context,vacancy):!canManageVacancyRecord(context,vacancy))throw new CmsError('forbidden','Je hebt geen rechten voor deze vacaturehandeling.',403);
}
export function requireVacancyApplication(context:VacancyContext,state:VacancyWorkspace,application:Pick<VacancyApplication,'vacancyId'|'assigneeId'>,action='update'){
 if(!canAccessVacancyApplication(context,state,application,action))throw new CmsError('forbidden','Je hebt geen toegang tot deze reactie of handeling.',403);
}
export function assertVacancyVersion(record:{version:number}|undefined,expectedVersion:number){
 if(!record)throw new CmsError('missing','Dit onderdeel is niet meer beschikbaar.',404);
 if(record.version!==expectedVersion)throw new CmsError('vacancy-conflict','Dit onderdeel is elders gewijzigd. Je invoer blijft behouden; laad de actuele versie om te vergelijken.',409,{version:record.version});
}
export async function vacancyContext(tx:any,p:Principal):Promise<VacancyContext>{
 if(!['vacancies','vacancy-applications'].some(module=>p.grants.some(g=>(g.module===module||g.module==='*'))))throw new CmsError('forbidden','Je hebt geen toegang tot Vacatures & vrijwilligers.',403);
 const [linked]=await tx`select a.person_id from cms_person_accounts a join cms_records r on r.id=a.person_id left join cms_directory_profiles d on d.person_id=r.id where a.user_id=${p.id} and r.deleted_at is null and coalesce(d.data->>'status','active')<>'archived'`;
 const committeeRows=await tx`select id,draft from cms_records where module='committees' and deleted_at is null and draft->>'active'='true' order by id`;
 const committeeIds=committeeRows.filter((c:any)=>(c.draft.members||[]).some((m:any)=>m.personId===linked?.person_id)).map((c:any)=>c.id);
 const staffRows=await tx`select u.id,u.name,m.board_role,r.name as role,r.team_scoped,coalesce((select jsonb_agg(jsonb_build_object('module',g.module,'action',g.action)) from cms_grants g where g.role_id=m.role_id),'[]'::jsonb) as grants from auth_user u join cms_memberships m on m.user_id=u.id join cms_roles r on r.id=m.role_id where m.active=true and coalesce(u.banned,false)=false order by lower(u.name),u.id`;
 const staff:VacancyStaff[]=staffRows.filter((r:any)=>withVacancyBoardGrants(grantsWithPersonalBoardRole(r.grants,r.board_role,r.team_scoped),r.team_scoped).some(g=>(g.module==='vacancies'||g.module==='vacancy-applications'||g.module==='*')&&['create','update','manage','read','*'].includes(g.action))).map((r:any)=>{const grants=withVacancyBoardGrants(grantsWithPersonalBoardRole(r.grants,r.board_role,r.team_scoped),r.team_scoped);const allows=(action:string)=>grants.some(g=>(g.module==='vacancy-applications'||g.module==='*')&&[action,'manage','*'].includes(g.action));return {id:r.id,name:r.name,role:r.role,canHandleApplications:allows('read')&&allows('update')};});
 const canDirectory=!p.teamScoped&&(has(p,'directory','read')||has(p,'directory','manage'));
 const people=canDirectory?(await tx`select r.id,r.draft->>'name' as name from cms_records r left join cms_directory_profiles d on d.person_id=r.id where r.module='people' and r.deleted_at is null and coalesce(d.data->>'status','active')<>'archived' order by lower(r.draft->>'name'),r.id limit 1000`).map((r:any)=>({id:r.id,name:r.name||'Clubpersoon'})):[];
 const teams=(await tx`select id,name from cms_teams order by name,id`).filter((r:any)=>!p.teamScoped||p.teams.includes(r.id)).map((r:any)=>({id:r.id,name:r.name}));
 return {p,personId:linked?.person_id||'',committeeIds,staff,teams,people,committees:committeeRows.filter((c:any)=>!p.teamScoped&&(vacancyGlobal(p,'vacancies')||committeeIds.includes(c.id))).map((r:any)=>({id:r.id,name:r.draft.name||'Commissie'}))};
}
export function vacancyScopeHash(context:VacancyContext){return vacancyHash({actor:context.p.id,grants:[...context.p.grants].sort((a,b)=>(a.module+':'+a.action).localeCompare(b.module+':'+b.action)),teamScoped:context.p.teamScoped,teams:[...context.p.teams].sort(),personId:context.personId,committeeIds:[...context.committeeIds].sort(),boardRoles:explicitPersonalBoardRoles(context.p.grants)});}

export async function canAssignVacancyApplication(tx:any,state:VacancyWorkspace,application:Pick<VacancyApplication,'vacancyId'|'assigneeId'>,userId:string){if(!userId)return true;try{const target=await vacancyContext(tx,await actorPrincipal(userId,tx)),assigned={...application,assigneeId:userId};return canAccessVacancyApplication(target,state,assigned,'read')&&canAccessVacancyApplication(target,state,assigned,'update');}catch{return false;}}
