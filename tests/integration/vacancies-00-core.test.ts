import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import {sqlClient,closeDb} from '../../db';
import {databaseOptions} from '../../lib/server/database-config';
import {executeVacancyCommand} from '../../lib/server/vacancy-commands';
import {submitPublicVacancyApplication} from '../../lib/server/vacancy-public';
import {readVacanciesForActor} from '../../lib/server/vacancy-workspace';
import {publicVacancies} from '../../lib/server/vacancy-store';
import {defaultVacancySettings,vacancyContent,type VacancyWorkspace} from '../../lib/cms/vacancies';
import {assertLocalSupabaseTests} from '../helpers/supabase-auth';
import {vacancyContentFixture,vacancyApplicationFixture} from '../helpers/vacancies-fixtures';
import {insertVacancyActor,vacancyAllGrants,vacancyOperation,vacancyRequest,rollbackVacancyFixture} from '../helpers/vacancies-server-fixtures';

assertLocalSupabaseTests();
const sql=sqlClient(),migrationUrl=process.env.MIGRATION_DATABASE_URL||process.env.DATABASE_URL!;
assert.ok(['127.0.0.1','localhost'].includes(new URL(migrationUrl).hostname));
const inspection=postgres(migrationUrl,databaseOptions(1));after(async()=>{await inspection.end();await closeDb();});
async function create(tx:any,actor:string,patch:Parameters<typeof vacancyContentFixture>[0]={},scope:{ownerId?:string;backupId?:string;committeeId?:string;teamId?:string;publish?:boolean}={}){
 const content=vacancyContentFixture(patch),result=await executeVacancyCommand(actor,vacancyOperation('save-vacancy',undefined,0,{content,ownerId:scope.ownerId||actor,backupId:scope.backupId||'',committeeId:scope.committeeId||'',teamId:scope.teamId||'',action:scope.publish===false?'save':'publish'}),tx);
 const vacancy=result.vacancies.find((row:any)=>row.slug===content.slug);assert.ok(vacancy);return {vacancy,result};
}
async function submit(tx:any,vacancyId?:string,patch:Parameters<typeof vacancyApplicationFixture>[0]={}){const input=vacancyApplicationFixture({vacancyId,...patch}),receipt=await submitPublicVacancyApplication(vacancyRequest(input,'','/api/vacancies/applications'),input,tx);const [row]=await tx`select id,data,version from cms_vacancy_applications where operation_id=${input.operationId}::uuid`;assert.ok(row);return {input,receipt,application:{...row.data,version:row.version},id:row.id};}
const rejects=(status:number)=>(error:any)=>error.status===status;

test('vacancies migration exposes no sample jobs or candidate data and keeps every new table server-only',async()=>{
 const rows=await inspection`select c.relname,c.relrowsecurity,has_table_privilege('anon',c.oid,'select') or has_table_privilege('anon',c.oid,'insert') or has_table_privilege('anon',c.oid,'update') or has_table_privilege('anon',c.oid,'delete') as anon_access,has_table_privilege('authenticated',c.oid,'select') or has_table_privilege('authenticated',c.oid,'insert') or has_table_privilege('authenticated',c.oid,'update') or has_table_privilege('authenticated',c.oid,'delete') as authenticated_access from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and (c.relname='cms_vacancies' or c.relname like 'cms_vacancy_%') and c.relkind='r' order by c.relname`;
 assert.ok(rows.length>=10);for(const row of rows){assert.equal(row.relrowsecurity,true,row.relname);assert.equal(row.anon_access,false,row.relname);assert.equal(row.authenticated_access,false,row.relname);}
 assert.equal((await sql`select count(*)::int as n from cms_vacancies`)[0].n,0,'Migration and first-install seed must not publish demo vacancies');assert.equal((await sql`select count(*)::int as n from cms_vacancy_applications`)[0].n,0);
 const publicDto=await publicVacancies();assert.deepEqual(publicDto.vacancies,[]);assert.equal(publicDto.privacy.retentionDays,null);assert.equal(publicDto.privacy.poolDays,null);
});

test('vacancies production commands preserve live, scheduled and original response snapshots independently',async()=>rollbackVacancyFixture(sql,async tx=>{
 const actor=await insertVacancyActor(tx),{vacancy}=await create(tx,actor.id),before=(await publicVacancies(tx)).vacancies.find(row=>row.id===vacancy.id)!;assert.ok(before);
 const application=await submit(tx,vacancy.id),snapshot=JSON.stringify(application.application.vacancySnapshot);
 let result=await executeVacancyCommand(actor.id,vacancyOperation('save-vacancy',vacancy.id,vacancy.version,{content:{...vacancyContent(vacancy),title:'PRIVE LATER CONCEPT'},ownerId:actor.id,backupId:'',committeeId:'',action:'review'}),tx);
 assert.equal((await publicVacancies(tx)).vacancies.find(row=>row.id===vacancy.id)!.title,before.title);
 let current=result.vacancies.find((row:any)=>row.id===vacancy.id)!;
 result=await executeVacancyCommand(actor.id,vacancyOperation('publish-vacancy',vacancy.id,current.version,{publishAt:'2098-12-10T09:00:00Z'}),tx);current=result.vacancies.find((row:any)=>row.id===vacancy.id)!;const frozen=JSON.stringify(current.scheduled),scheduledVersion=current.scheduledVersion;
 result=await executeVacancyCommand(actor.id,vacancyOperation('save-vacancy',vacancy.id,current.version,{content:{...vacancyContent(current),title:'PRIVE ONBEOORDEELDE TEKST'},ownerId:actor.id,backupId:'',committeeId:'',action:'save'}),tx);current=result.vacancies.find((row:any)=>row.id===vacancy.id)!;
 assert.equal(JSON.stringify(current.scheduled),frozen);assert.equal(current.scheduledVersion,scheduledVersion);assert.equal(JSON.stringify((await tx`select data from cms_vacancy_applications where id=${application.id}`)[0].data.vacancySnapshot),snapshot);
 const publicDto=await publicVacancies(tx,'2098-12-11T12:00:00Z');assert.equal(publicDto.vacancies.find(row=>row.id===vacancy.id)!.title,before.title);for(const secret of ['PRIVE LATER CONCEPT','PRIVE ONBEOORDEELDE TEKST',application.application.name,application.application.email,actor.id])assert.equal(JSON.stringify(publicDto).includes(secret),false,secret);
 const [publication]=await tx`select id,snapshot from cms_vacancy_publications where vacancy_id=${vacancy.id} order by version limit 1`;assert.ok(publication);
 await assert.rejects(tx.savepoint(async(savepoint:any)=>{await savepoint`update cms_vacancy_publications set snapshot='{}'::jsonb where id=${publication.id}::uuid`;}));
 assert.deepEqual((await tx`select snapshot from cms_vacancy_publications where id=${publication.id}::uuid`)[0].snapshot,publication.snapshot);
 const [source]=await tx`select data,version from cms_vacancy_applications where id=${application.id}`;await assert.rejects(tx.savepoint(async(savepoint:any)=>{await savepoint`update cms_vacancy_applications set data=jsonb_set(jsonb_set(data,'{sourceVacancySnapshot}','null'::jsonb),'{version}',to_jsonb(version+1)),version=version+1 where id=${application.id}`;}));assert.deepEqual((await tx`select data,version from cms_vacancy_applications where id=${application.id}`)[0],source);
}));

test('vacancies public intake commits a minimal receipt, exact source and durable mail atomically with independent pool consent',async()=>rollbackVacancyFixture(sql,async tx=>{
 const actor=await insertVacancyActor(tx),{vacancy}=await create(tx,actor.id),settings={...defaultVacancySettings(),replyDays:3,retentionDays:90,poolDays:365,defaultOwnerId:actor.id,notificationEmail:'notify@example.invalid'};
 const before=await readVacanciesForActor(actor.id,tx);await executeVacancyCommand(actor.id,vacancyOperation('save-settings',undefined,before.settingsVersion,{settings}),tx);
 const received=await submit(tx,vacancy.id,{email:'  ROBIN@EXAMPLE.INVALID  ',name:'  Robin Voorbeeld  '});assert.deepEqual(Object.keys(received.receipt).sort(),['mailStatus','receivedAt','reference']);assert.equal(received.receipt.mailStatus,'queued');assert.match(received.receipt.reference,/^REA-\d{4}-\d{4,}$/);assert.equal(received.application.name,'Robin Voorbeeld');assert.equal(received.application.email,'robin@example.invalid');assert.equal(received.application.poolConsent,false);assert.equal(received.application.poolUntil,'');assert.equal(received.application.vacancyVersion,vacancy.liveVersion);
 for(const field of ['name','email','phone','motivation','availability','assigneeId','id','vacancySnapshot'])assert.equal(field in received.receipt,false,field);
 const deliveries=await tx`select id,status,job_id,recipient from cms_vacancy_mail_deliveries where application_id=${received.id}`;assert.ok(deliveries.length>=1);assert.ok(deliveries.every((row:any)=>row.status==='queued'&&row.job_id));
 for(const delivery of deliveries){const [job]=await tx`select kind,status,payload from cms_jobs where id=${delivery.job_id}`;assert.equal(job.kind,'vacancy-mail');assert.equal(job.status,'pending');assert.equal(JSON.stringify(job.payload).includes('robin@example.invalid'),false,'Durable jobs carry a delivery reference, not candidate details');}
 const general=await submit(tx,undefined,{kind:'interest'});assert.equal(general.application.vacancyId,'');assert.equal(general.application.vacancySnapshot,null);assert.equal(general.application.assigneeId,actor.id);assert.equal(general.application.poolConsent,false);
}));

test('vacancies public retries survive closure, reject changed payloads and never create another mail task',async()=>rollbackVacancyFixture(sql,async tx=>{
 const actor=await insertVacancyActor(tx),{vacancy}=await create(tx,actor.id),first=await submit(tx,vacancy.id),jobsBefore=(await tx`select id from cms_vacancy_mail_deliveries where application_id=${first.id}`).map((row:any)=>row.id);
 await executeVacancyCommand(actor.id,vacancyOperation('recruitment-vacancy',vacancy.id,vacancy.version,{recruitment:'closed'}),tx);
 const receipt=await submitPublicVacancyApplication(vacancyRequest(first.input,'','/api/vacancies/applications'),first.input,tx);assert.deepEqual(receipt,first.receipt);assert.equal((await tx`select id from cms_vacancy_applications where operation_id=${first.input.operationId}::uuid`).length,1);assert.deepEqual((await tx`select id from cms_vacancy_mail_deliveries where application_id=${first.id}`).map((row:any)=>row.id),jobsBefore);
 const changed={...first.input,motivation:'Andere aanvraag met een bestaande operatiecode'};await assert.rejects(submitPublicVacancyApplication(vacancyRequest(changed,'','/api/vacancies/applications'),changed,tx),rejects(409));
 const newClosed={...first.input,operationId:crypto.randomUUID()};await assert.rejects(submitPublicVacancyApplication(vacancyRequest(newClosed,'','/api/vacancies/applications'),newClosed,tx),rejects(409));
}));

test('vacancies content, publication and applicant rights are independent at the real database command boundary',async()=>rollbackVacancyFixture(sql,async tx=>{
 const admin=await insertVacancyActor(tx),editor=await insertVacancyActor(tx,[{module:'vacancies',action:'read'},{module:'vacancies',action:'create'},{module:'vacancies',action:'update'}]),candidate=await insertVacancyActor(tx,[{module:'vacancy-applications',action:'read'},{module:'vacancy-applications',action:'update'}]);
 const {vacancy}=await create(tx,admin.id,{}, {ownerId:editor.id}),received=await submit(tx,vacancy.id),editorView=await readVacanciesForActor(editor.id,tx);assert.equal(received.application.assigneeId,'','A content-only owner cannot acquire candidate authority through automatic assignment');assert.ok(editorView.vacancies.some((row:any)=>row.id===vacancy.id));assert.equal(editorView.applications.length,0);assert.equal(editorView.events.length,0);assert.equal(editorView.deliveries.length,0);assert.equal(editorView.onboarding.length,0);
 await assert.rejects(executeVacancyCommand(editor.id,vacancyOperation('publish-vacancy',vacancy.id,vacancy.version,{publishAt:''}),tx),rejects(403));await assert.rejects(executeVacancyCommand(editor.id,vacancyOperation('add-note',received.id,received.application.version,{text:'Onbevoegd'}),tx),rejects(403));
 assert.equal((await readVacanciesForActor(candidate.id,tx)).applications.length,0);
 await executeVacancyCommand(admin.id,vacancyOperation('update-application',received.id,received.application.version,{patch:{assigneeId:candidate.id}}),tx);const candidateView=await readVacanciesForActor(candidate.id,tx);assert.equal(candidateView.applications.length,1);assert.equal(candidateView.applications[0].id,received.id);assert.equal(candidateView.capabilities.manage,false);assert.equal(candidateView.capabilities.publish,false);
 await assert.rejects(executeVacancyCommand(candidate.id,vacancyOperation('archive-vacancy',vacancy.id,vacancy.version,{}),tx),rejects(403));
 const backed=await create(tx,admin.id,{}, {ownerId:editor.id,backupId:candidate.id}),backupReceived=await submit(tx,backed.vacancy.id,{email:'backup-qualified@example.invalid'});assert.equal(backupReceived.application.assigneeId,candidate.id,'The fresh, qualified replacement can receive the dossier within its explicit scope');
 await executeVacancyCommand(admin.id,vacancyOperation('save-vacancy',vacancy.id,vacancy.version,{content:{...vacancyContent(vacancy),title:'PRIVE INHOUDSCONCEPT',intro:'PRIVE INGEPLANDE INTRODUCTIE'},ownerId:editor.id,backupId:'',committeeId:'',action:'schedule',publishAt:'2098-12-10T09:00:00Z'}),tx);const limited=await readVacanciesForActor(candidate.id,tx);assert.ok(limited.vacancies.some(row=>row.id===vacancy.id&&row.title===vacancy.live!.title));for(const secret of ['PRIVE INHOUDSCONCEPT','PRIVE INGEPLANDE INTRODUCTIE'])assert.equal(JSON.stringify(limited).includes(secret),false,'Candidate-only authority must not leak unpublished or scheduled content');
}));

test('vacancies current committee and team membership fence reads, direct writes and cached retries',async()=>rollbackVacancyFixture(sql,async tx=>{
 const ownTeam='vacancy-team-'+crypto.randomUUID(),otherTeam='vacancy-team-'+crypto.randomUUID(),admin=await insertVacancyActor(tx),member=await insertVacancyActor(tx,[{module:'vacancies',action:'read'},{module:'vacancy-applications',action:'read'},{module:'vacancy-applications',action:'update'}]),teamActor=await insertVacancyActor(tx,[{module:'*',action:'*'}],{teamScoped:true,teams:[otherTeam]});
 const committeeId='vacancy-committee-'+crypto.randomUUID(),committee={id:committeeId,name:'Fictieve bevoegde commissie',description:'',color:'#0755a7',active:true,members:[{personId:member.personId,role:'Lid'}]};await tx`insert into cms_teams(id,name) values (${ownTeam},'Fictief eigen team')`;await tx`insert into cms_records(id,module,title,draft) values (${committeeId},'committees',${committee.name},${tx.json(committee)})`;
 const {vacancy}=await create(tx,admin.id,{}, {committeeId,teamId:ownTeam}),received=await submit(tx,vacancy.id),operation=vacancyOperation('add-note',received.id,received.application.version,{text:'Eigen geautoriseerde commissienotitie'});await executeVacancyCommand(member.id,operation,tx);await executeVacancyCommand(member.id,operation,tx);
 assert.equal((await tx`select id from cms_vacancy_application_events where application_id=${received.id} and data->>'text'='Eigen geautoriseerde commissienotitie'`).length,1);
 assert.equal((await readVacanciesForActor(teamActor.id,tx)).applications.length,0);await assert.rejects(executeVacancyCommand(teamActor.id,{...operation,operationId:crypto.randomUUID()},tx),rejects(403));
 await tx`update cms_records set draft=jsonb_set(draft,'{members}','[]'::jsonb) where id=${committeeId}`;assert.equal((await readVacanciesForActor(member.id,tx)).applications.length,0);await assert.rejects(executeVacancyCommand(member.id,operation,tx),rejects(403));
}));

test('vacancies optimistic conflicts and operation payload mismatches preserve newer records and do not audit failed operations',async()=>rollbackVacancyFixture(sql,async tx=>{
 const actor=await insertVacancyActor(tx),{vacancy}=await create(tx,actor.id),received=await submit(tx,vacancy.id),operation=vacancyOperation('add-note',received.id,received.application.version,{text:'Actuele interne notitie'});await executeVacancyCommand(actor.id,operation,tx);
 await assert.rejects(executeVacancyCommand(actor.id,{...operation,input:{text:'Andere invoer bij dezelfde code'}},tx),rejects(409));
 const before=(await tx`select data,version from cms_vacancy_applications where id=${received.id}`)[0],stale=vacancyOperation('update-application',received.id,received.application.version,{patch:{status:'contacted',nextAction:'Verouderde browserinvoer'}});
 await assert.rejects(executeVacancyCommand(actor.id,stale,tx),rejects(409));assert.deepEqual((await tx`select data,version from cms_vacancy_applications where id=${received.id}`)[0],before);assert.equal((await tx`select id from cms_audit where request_id=${stale.operationId}`).length,0);
 await tx`update cms_memberships set active=false where user_id=${actor.id}`;await assert.rejects(executeVacancyCommand(actor.id,operation,tx),rejects(403));
}));

test('vacancies personal chair and secretary authority is per-account, fresh and does not rewrite shared grants',async()=>rollbackVacancyFixture(sql,async tx=>{
 const chair=await insertVacancyActor(tx,[],{boardRole:'chair'}),secretary=await insertVacancyActor(tx,[],{boardRole:'secretary'}),member=await insertVacancyActor(tx,[],{boardRole:'member'}),wildcard=await insertVacancyActor(tx,[{module:'*',action:'*'}]);
 const sharedBefore=await tx`select role_id,module,action from cms_grants where role_id in ${tx([chair.roleId,secretary.roleId,member.roleId,wildcard.roleId])} order by role_id,module,action`;
 const {vacancy}=await create(tx,chair.id),received=await submit(tx,vacancy.id);for(const actor of [chair,secretary,wildcard]){const workspace=await readVacanciesForActor(actor.id,tx);assert.equal(workspace.capabilities.manage,true);assert.ok(workspace.applications.some((row:any)=>row.id===received.id));}
 await assert.rejects(readVacanciesForActor(member.id,tx),rejects(403));await tx`update cms_memberships set board_role='member' where user_id=${chair.id}`;await assert.rejects(readVacanciesForActor(chair.id,tx),rejects(403));
 assert.deepEqual(await tx`select role_id,module,action from cms_grants where role_id in ${tx([chair.roleId,secretary.roleId,member.roleId,wildcard.roleId])} order by role_id,module,action`,sharedBefore);
}));
