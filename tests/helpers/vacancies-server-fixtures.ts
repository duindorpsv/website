import {randomUUID} from 'node:crypto';
import {createCmsSeed} from '../../lib/cms/seed';
import {directoryProfileTemplate} from '../../lib/cms/directory';
import {assertLocalSupabaseTests} from './supabase-auth';
import type {Principal} from '../../lib/server/permissions';

export const vacancyAllGrants:Principal['grants']=[{module:'vacancies',action:'read'},{module:'vacancies',action:'create'},{module:'vacancies',action:'update'},{module:'vacancies',action:'manage'},{module:'vacancies',action:'publish'},{module:'vacancy-applications',action:'read'},{module:'vacancy-applications',action:'update'},{module:'vacancy-applications',action:'manage'},{module:'vacancy-applications',action:'mail'},{module:'vacancy-applications',action:'privacy'},{module:'directory',action:'read'},{module:'directory',action:'create'},{module:'directory',action:'manage'},{module:'people',action:'read'},{module:'people',action:'create'},{module:'people',action:'update'},{module:'pages',action:'read'},{module:'pages',action:'create'},{module:'pages',action:'update'}];
/** Uses the real local tables; no user-created role or browser identity is trusted. */
export async function insertVacancyActor(tx:any,grants:Principal['grants']=vacancyAllGrants,options:{teamScoped?:boolean;boardRole?:'chair'|'secretary'|'member'|'committee';teams?:string[]}={}){
 assertLocalSupabaseTests();const id=randomUUID(),roleId='vacancy-fixture-'+randomUUID(),personId='vacancy-person-'+randomUUID(),email=id+'@example.invalid';
 await tx`insert into auth_user(id,name,email) values (${id},'Fictieve vacaturebeheerder',${email})`;
 await tx`insert into cms_roles(id,name,team_scoped) values (${roleId},'Fictieve vacature-testrol',${!!options.teamScoped})`;
 for(const grant of grants)await tx`insert into cms_grants(role_id,module,action) values (${roleId},${grant.module},${grant.action})`;
 await tx`insert into cms_memberships(user_id,role_id,board_role) values (${id},${roleId},${options.boardRole||null})`;
 const person={...createCmsSeed().people[0],id:personId,name:'Fictieve vacaturebeheerder',role:'',group:'',email,phone:'',showContact:false,published:false,teamId:'',bio:'',mediaId:''};
 await tx`insert into cms_records(id,module,title,draft) values (${personId},'people',${person.name},${tx.json(person)})`;
 await tx`insert into cms_directory_profiles(person_id,data) values (${personId},${tx.json(directoryProfileTemplate(personId))})`;
 await tx`insert into cms_person_accounts(person_id,user_id) values (${personId},${id})`;
 for(const teamId of options.teams||[]){await tx`insert into cms_teams(id,name) values (${teamId},'Fictief proefteam') on conflict do nothing`;await tx`insert into cms_user_teams(user_id,team_id) values (${id},${teamId})`;}
 return {id,personId,email,roleId,person};
}
export function vacancyRequest(body?:unknown,cookie='',path='/api/cms/vacancies/commands',signal?:AbortSignal){return new Request(new URL(path,process.env.APP_BASE_URL!),{method:body===undefined?'GET':'POST',headers:{origin:new URL(process.env.APP_BASE_URL!).origin,'content-type':'application/json',cookie,'user-agent':'vacancy-isolated-fixture'},...(body===undefined?{}:{body:JSON.stringify(body)}),...(signal?{signal}:{})});}
export function vacancyOperation(command:string,id:string|undefined,expectedVersion:number,input:unknown={}){return {operationId:randomUUID(),command,...(id?{id}:{}),expectedVersion,input};}
export async function rollbackVacancyFixture(sql:any,run:(tx:any)=>Promise<void>){const rollback=Symbol('vacancy-fixture-rollback');try{await sql.begin(async(tx:any)=>{await run(tx);throw rollback;});}catch(error){if(error!==rollback)throw error;}}

export async function createPublishedVacancy(tx:any,userId:string,patch:Partial<import('../../lib/cms/vacancies').VacancyContent>={},scope:{ownerId?:string;backupId?:string;committeeId?:string;teamId?:string;publish?:boolean}={}){
 const {executeVacancyCommand}=await import('../../lib/server/vacancy-commands'),{vacancyContentFixture}=await import('./vacancies-fixtures');const content=vacancyContentFixture(patch);
 const result=await executeVacancyCommand(userId,vacancyOperation('save-vacancy',undefined,0,{content,ownerId:scope.ownerId||userId,backupId:scope.backupId||'',committeeId:scope.committeeId||'',teamId:scope.teamId||'',action:scope.publish===false?'save':'publish'}),tx);
 const vacancy=result.vacancies.find(row=>row.slug===content.slug);if(!vacancy)throw Error('Synthetic vacancy was not created');return {vacancy,result};
}
export async function receiveVacancyApplication(tx:any,vacancyId?:string,patch:Partial<import('../../lib/cms/vacancies').ApplicationInput>={}){
 const {submitPublicVacancyApplication}=await import('../../lib/server/vacancy-public'),{vacancyApplicationFixture}=await import('./vacancies-fixtures');const input=vacancyApplicationFixture({vacancyId,...patch}),receipt=await submitPublicVacancyApplication(vacancyRequest(input,'','/api/vacancies/applications'),input,tx);
 const [record]=await tx`select id,data,version from cms_vacancy_applications where operation_id=${input.operationId}::uuid`;if(!record)throw Error('Synthetic public application was not received');return {input,receipt,id:record.id,application:{...record.data,version:record.version} as import('../../lib/cms/vacancies').VacancyApplication};
}
