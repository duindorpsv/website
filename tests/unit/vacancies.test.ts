import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {emptyVacancyWorkspace,createVacancy,saveVacancy,publishVacancy,getPublicVacancies,getPublicVacancy,vacancyContent,submitVacancyApplication,updateVacancyApplication,completeVacancyPlacement,vacancyRequiresAppointment,canViewVacancyApplication,addVacancyApplicationNote,toggleVacancyOnboarding,setVacancyRecruitment,archiveVacancy,vacancyNeedsAttention,defaultVacancySettings,type VacancyWorkspace} from '../../lib/cms/vacancies';
import {vacancyContentFixture,vacancyApplicationFixture,vacancyFixtureTime as now} from '../helpers/vacancies-fixtures';

const editor='fixture-content-editor',publisher='fixture-publisher',candidateManager='fixture-candidate-manager',outsider='fixture-unrelated-committee';
function fixture(patch:Parameters<typeof vacancyContentFixture>[0]={}){
 const workspace=emptyVacancyWorkspace();workspace.access={createUserIds:[editor,publisher],manageUserIds:[editor,publisher],publishUserIds:[publisher],applicationUserIds:[candidateManager,publisher]};
 workspace.staff=[{id:publisher,name:'Fictieve voorzitter',role:'Voorzitter'},{id:candidateManager,name:'Fictieve behandelaar',role:'Behandelaar'}];workspace.settings={...defaultVacancySettings(),defaultOwnerId:candidateManager,retentionDays:90,poolDays:365};
 const vacancy=createVacancy(workspace,vacancyContentFixture(patch),publisher,now);publishVacancy(workspace,vacancy.id,publisher,'',now);
 return {workspace,vacancy};
}
function receive(workspace:VacancyWorkspace,vacancyId?:string,patch:Parameters<typeof vacancyApplicationFixture>[0]={}){return submitVacancyApplication(workspace,vacancyApplicationFixture({vacancyId,...patch}),now);}

test('vacancies: production starts empty with no configured retention or pool policy and no implicit actor authority',()=>{
 const workspace=emptyVacancyWorkspace();assert.deepEqual(workspace.vacancies,[]);assert.deepEqual(workspace.applications,[]);assert.deepEqual(workspace.staff,[]);
 assert.equal(workspace.settings.replyDays,null);assert.equal(workspace.settings.retentionDays,null);assert.equal(workspace.settings.poolDays,null);assert.equal(workspace.settings.remindersEnabled,false);
 assert.throws(()=>createVacancy(workspace,vacancyContentFixture(),publisher,now),/toegang/);
});
test('v79 public projection excludes internal identities, histories, candidates and unpublished content',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id);addVacancyApplicationNote(workspace,application.id,'VERTROUWELIJKE NOTITIE',candidateManager,now);
 const hidden=createVacancy(workspace,vacancyContentFixture({title:'VERBORGEN CONCEPT'}),publisher,now);assert.equal(hidden.live,null);
 const rows=getPublicVacancies(workspace,now);assert.equal(rows.length,1);
 for(const row of rows)for(const key of ['ownerId','backupId','committeeId','applications','revisions','assigneeId','live','scheduled','access'])assert.equal(key in row,false,key);
 for(const secret of ['Robin Voorbeeld','robin@example.invalid','VERTROUWELIJKE NOTITIE','VERBORGEN CONCEPT',publisher,candidateManager])assert.equal(JSON.stringify(rows).includes(secret),false,secret);
});
test('v79 fixture uses an existing local image without adding production sample vacancies',()=>{assert.ok(existsSync(join(process.cwd(),'public',vacancyContentFixture().image)));});
test('v79 saved draft and review state retain the exact public version until explicit publication',()=>{
 const {workspace,vacancy}=fixture(),before=structuredClone(getPublicVacancy(workspace,vacancy.id,now));
 saveVacancy(workspace,vacancy.id,{...vacancyContent(vacancy),title:'Een nieuwe interne titel'},editor,vacancy.version,now);vacancy.publication='review';
 assert.deepEqual(getPublicVacancy(workspace,vacancy.id,now),before);
 publishVacancy(workspace,vacancy.id,publisher,'',now);assert.equal(getPublicVacancy(workspace,vacancy.id,now)?.title,'Een nieuwe interne titel');assert.ok(vacancy.revisions.length>=2);
});
test('v79 scheduled snapshot remains frozen and public reads never activate unapproved draft content',()=>{
 const {workspace,vacancy}=fixture(),old=getPublicVacancy(workspace,vacancy.id,now)!;
 saveVacancy(workspace,vacancy.id,{...vacancyContent(vacancy),title:'Bevroren goedgekeurde tekst'},editor,vacancy.version,now);publishVacancy(workspace,vacancy.id,publisher,'2026-12-10T09:00:00Z',now);
 const scheduled=structuredClone(vacancy.scheduled),scheduledVersion=vacancy.scheduledVersion;
 saveVacancy(workspace,vacancy.id,{...vacancyContent(vacancy),title:'Later onbeoordeeld concept'},editor,vacancy.version,now);
 assert.deepEqual(vacancy.scheduled,scheduled);assert.equal(vacancy.scheduledVersion,scheduledVersion);
 assert.equal(getPublicVacancy(workspace,vacancy.id,'2026-12-11T12:00:00Z')?.title,old.title,'Only the authorized server worker activates due publication');
});
test('v79 public submission validates name, email, body lengths, question text and privacy confirmation',()=>{
 const {workspace,vacancy}=fixture();
 for(const patch of [{email:'invalid'},{name:' '},{privacyAccepted:false},{motivation:'x'.repeat(5001)},{availability:'x'.repeat(1501)},{phone:'x'.repeat(41)},{kind:'question' as const,motivation:'  '},{website:'https://spam.example.invalid'}])assert.throws(()=>receive(workspace,vacancy.id,patch));
 assert.equal(workspace.applications.length,0);
 const row=receive(workspace,vacancy.id);assert.equal(row.poolConsent,false);assert.equal(row.poolUntil,'');assert.equal(row.vacancyTitle,vacancy.live!.title);assert.equal(row.vacancyVersion,vacancy.liveVersion);assert.equal(row.assigneeId,publisher);
});
test('v79 retries remain idempotent after recruitment closes and changed payloads cannot reuse an operation',()=>{
 const {workspace,vacancy}=fixture(),input=vacancyApplicationFixture({vacancyId:vacancy.id}),first=submitVacancyApplication(workspace,input,now);
 setVacancyRecruitment(workspace,vacancy.id,'closed',publisher,now);assert.equal(submitVacancyApplication(workspace,input,now).id,first.id);assert.equal(workspace.applications.length,1);
 assert.throws(()=>submitVacancyApplication(workspace,{...input,name:'Andere Voorbeeld'},now),/al verwerkt/);assert.throws(()=>submitVacancyApplication(workspace,{...input,poolConsent:true},now),/al verwerkt/);
});
test('v79 closing day stays inclusive through midnight in Europe/Amsterdam, including summer dates',()=>{
 for(const [closesAt,inside,outside] of [['2026-12-31','2026-12-31T22:59:59Z','2026-12-31T23:00:00Z'],['2027-07-31','2027-07-31T21:59:59Z','2027-07-31T22:00:00Z']]){
  const {workspace,vacancy}=fixture({closesAt});assert.equal(getPublicVacancy(workspace,vacancy.id,inside)?.canApply,true);assert.equal(getPublicVacancy(workspace,vacancy.id,outside)?.canApply,false);
  assert.throws(()=>submitVacancyApplication(workspace,vacancyApplicationFixture({vacancyId:vacancy.id}),outside),/reactietermijn/);
 }
});
test('v79 paused, closed and filled recruitment reject manual submissions',()=>{
 for(const status of ['paused','closed','filled'] as const){const {workspace,vacancy}=fixture();setVacancyRecruitment(workspace,vacancy.id,status,publisher,now);assert.throws(()=>receive(workspace,vacancy.id));}
 const {workspace,vacancy}=fixture();vacancy.filled=vacancy.live!.positions;assert.throws(()=>receive(workspace,vacancy.id),/plekken/);
});
test('v79 general interest needs no vacancy and never implicitly joins the later-contact pool',()=>{
 const {workspace}=fixture(),row=receive(workspace,undefined,{kind:'interest'});assert.equal(row.vacancyId,'');assert.equal(row.vacancySnapshot,null);assert.equal(row.assigneeId,candidateManager);assert.equal(row.poolConsent,false);assert.equal(row.poolUntil,'');
});
test('v79 scoped ownership denies an unrelated committee and optimistic edits retain newer data',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id);assert.equal(canViewVacancyApplication(workspace,application,outsider),false);
 assert.throws(()=>addVacancyApplicationNote(workspace,application.id,'Buiten scope',outsider,now),/toegang/);
 const oldVersion=application.version;updateVacancyApplication(workspace,application.id,{status:'contacted',nextAction:'Fictief bellen'},candidateManager,oldVersion,now);
 assert.throws(()=>updateVacancyApplication(workspace,application.id,{status:'meeting'},candidateManager,oldVersion,now),/elders/);assert.equal(application.status,'contacted');assert.equal(application.nextAction,'Fictief bellen');
});
test('v79 content creation, publication and global candidate authority are independent',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id),content=createVacancy(workspace,vacancyContentFixture(),editor,now);
 saveVacancy(workspace,content.id,{...vacancyContent(content),intro:'Eigen nieuwe tekst'},editor,content.version,now);
 assert.throws(()=>publishVacancy(workspace,content.id,editor,'',now),/publicatierechten/);assert.equal(canViewVacancyApplication(workspace,application,editor),false);
 assert.throws(()=>addVacancyApplicationNote(workspace,application.id,'Onbevoegde inhoudsbeheerder',editor,now),/toegang/);
 addVacancyApplicationNote(workspace,application.id,'Uitsluitend via kandidaatbevoegdheid',candidateManager,now);assert.equal(workspace.events[0].actorId,candidateManager);
});
test('v79 original response snapshot remains byte-for-byte unchanged after later vacancy publication',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id),snapshot=JSON.stringify(application.vacancySnapshot),version=application.vacancyVersion;
 saveVacancy(workspace,vacancy.id,{...vacancyContent(vacancy),title:'Latere publieke versie'},editor,vacancy.version,now);publishVacancy(workspace,vacancy.id,publisher,'',now);
 assert.equal(JSON.stringify(application.vacancySnapshot),snapshot);assert.equal(application.vacancyVersion,version);assert.notEqual(application.vacancyTitle,vacancy.live!.title);
});
test('v79 a deliberate interest link records the chosen public version without rewriting the original source',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,undefined,{kind:'interest'}),target=getPublicVacancy(workspace,vacancy.id,now)!;
 updateVacancyApplication(workspace,application.id,{vacancyId:vacancy.id},candidateManager,application.version,now);
 assert.equal(application.vacancyId,vacancy.id);assert.equal(application.vacancyVersion,target.version);assert.deepEqual(application.vacancySnapshot,target);assert.equal(application.sourceVacancySnapshot,null);
});
test('v79 placement requires agreement and the original board appointment condition despite a later draft change',()=>{
 const {workspace,vacancy}=fixture({category:'Bestuur',requiresAppointment:true}),application=receive(workspace,vacancy.id),input={personId:'fixture-private-person',startDate:'2026-12-14',appointmentConfirmed:true};
 assert.throws(()=>completeVacancyPlacement(workspace,application.id,input,candidateManager,now),/afspraken/);
 assert.throws(()=>updateVacancyApplication(workspace,application.id,{status:'started'},candidateManager,application.version,now),/plaatsing/);
 updateVacancyApplication(workspace,application.id,{status:'agreed'},candidateManager,application.version,now);saveVacancy(workspace,vacancy.id,{...vacancyContent(vacancy),requiresAppointment:false},editor,vacancy.version,now);
 assert.throws(()=>completeVacancyPlacement(workspace,application.id,{...input,appointmentConfirmed:false},candidateManager,now),/benoeming/);
 completeVacancyPlacement(workspace,application.id,input,candidateManager,now);assert.equal(application.status,'started');assert.equal(workspace.onboarding.length,1);assert.equal(vacancy.recruitment,'filled');assert.equal('accounts' in workspace,false);assert.equal('people' in workspace,false);
 completeVacancyPlacement(workspace,application.id,input,candidateManager,now);assert.equal(workspace.onboarding.length,1);assert.equal(vacancy.filled,1);
});
test('v79 several places retain availability, onboarding is editable and no capacity can be exceeded',()=>{
 const {workspace,vacancy}=fixture({positions:3});vacancy.filled=1;const application=receive(workspace,vacancy.id);updateVacancyApplication(workspace,application.id,{status:'agreed'},candidateManager,application.version,now);
 completeVacancyPlacement(workspace,application.id,{personId:'fixture-person-two',startDate:'2026-12-08',appointmentConfirmed:false},candidateManager,now);assert.equal(vacancy.filled,2);assert.equal(vacancy.recruitment,'open');assert.equal(getPublicVacancy(workspace,vacancy.id,now)?.openPositions,1);
 const plan=workspace.onboarding[0];assert.ok(plan.items.length>=3);assert.ok(plan.items.every(item=>!item.done));toggleVacancyOnboarding(workspace,plan.id,plan.items[0].id,candidateManager);assert.equal(plan.items[0].done,true);
 const next=receive(workspace,vacancy.id);updateVacancyApplication(workspace,next.id,{status:'agreed'},candidateManager,next.version,now);vacancy.filled=3;
 assert.throws(()=>completeVacancyPlacement(workspace,next.id,{personId:'fixture-person-extra',startDate:'2026-12-08',appointmentConfirmed:false},candidateManager,now),/plekken/);
});
test('v79 archive removes public recruitment while retaining private candidate history',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id);archiveVacancy(workspace,vacancy.id,publisher,now);assert.equal(getPublicVacancy(workspace,vacancy.id,now),undefined);assert.equal(workspace.applications[0].id,application.id);
});
test('v79 impossible calendar dates reject instead of silently normalizing',()=>{
 const {workspace,vacancy}=fixture();assert.throws(()=>saveVacancy(workspace,vacancy.id,{...vacancyContent(vacancy),closesAt:'2026-02-31'},editor,vacancy.version,now),/sluitingsdatum/);
 const application=receive(workspace,vacancy.id);assert.throws(()=>updateVacancyApplication(workspace,application.id,{nextActionAt:'2026-02-31'},candidateManager,application.version,now),/datum/);
 assert.throws(()=>completeVacancyPlacement(workspace,application.id,{personId:'p1',startDate:'2026-02-31',appointmentConfirmed:false},candidateManager,now));
});
test('v79 unpublished draft capacity cannot grant additional placement or reopen a full vacancy',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id);updateVacancyApplication(workspace,application.id,{status:'agreed'},candidateManager,application.version,now);vacancy.filled=1;
 saveVacancy(workspace,vacancy.id,{...vacancyContent(vacancy),positions:5},editor,vacancy.version,now);
 assert.throws(()=>completeVacancyPlacement(workspace,application.id,{personId:'fixture-person',startDate:'2026-12-08',appointmentConfirmed:false},candidateManager,now),/plekken/);
 assert.throws(()=>setVacancyRecruitment(workspace,vacancy.id,'open',publisher,now),/plekken/);
});
test('v79 closing new recruitment still permits an agreed candidate to start with existing capacity',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id);updateVacancyApplication(workspace,application.id,{status:'agreed'},candidateManager,application.version,now);setVacancyRecruitment(workspace,vacancy.id,'closed',publisher,now);
 assert.equal(getPublicVacancy(workspace,vacancy.id,now)?.canApply,false);completeVacancyPlacement(workspace,application.id,{personId:'fixture-private-person',startDate:'2026-12-08',appointmentConfirmed:false},candidateManager,now);assert.equal(application.status,'started');
});
test('vacancies: withdrawing later-contact consent clears pool expiry and ordinary follow-up never extends retention',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id,{poolConsent:true}),retainedUntil=application.retainedUntil;assert.ok(application.poolUntil);
 updateVacancyApplication(workspace,application.id,{poolConsent:false,nextAction:'Rond lopende vraag af'},candidateManager,application.version,'2026-12-10T11:00:00Z');assert.equal(application.poolConsent,false);assert.equal(application.poolUntil,'');assert.equal(application.retainedUntil,retainedUntil);
});
test('vacancies: attention counts concern active unassigned or overdue follow-up only',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id);application.nextActionAt='2026-12-02';assert.equal(vacancyNeedsAttention(application,now),true);application.nextActionAt='2026-12-04';assert.equal(vacancyNeedsAttention(application,now),false);application.assigneeId='';assert.equal(vacancyNeedsAttention(application,now),true);
 for(const status of ['started','closed','withdrawn','no-match'] as const){application.status=status;assert.equal(vacancyNeedsAttention(application,now),false);}
});

test('vacancies: first completion anchors retention and later edits, reopening or policy changes never extend that deadline',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,vacancy.id);assert.equal(application.retainedUntil,'');
 updateVacancyApplication(workspace,application.id,{status:'closed'},candidateManager,application.version,now);const completedAt=application.completedAt,deadline=application.retainedUntil;assert.equal(deadline,'2027-03-03T11:00:00.000Z');
 updateVacancyApplication(workspace,application.id,{nextAction:'Administratieve afronding'},candidateManager,application.version,'2026-12-10T11:00:00Z');assert.equal(application.retainedUntil,deadline);
 updateVacancyApplication(workspace,application.id,{status:'contacted'},candidateManager,application.version,'2026-12-11T11:00:00Z');assert.equal(application.retainedUntil,'');workspace.settings.retentionDays=365;
 updateVacancyApplication(workspace,application.id,{status:'closed'},candidateManager,application.version,'2026-12-12T11:00:00Z');assert.equal(application.completedAt,completedAt);assert.equal(application.retainedUntil,deadline);
});
test('vacancies: repeated deliberate links preserve a general-interest original null snapshot',()=>{
 const {workspace,vacancy}=fixture(),application=receive(workspace,undefined,{kind:'interest'}),other=createVacancy(workspace,vacancyContentFixture(),publisher,now);publishVacancy(workspace,other.id,publisher,'',now);
 updateVacancyApplication(workspace,application.id,{vacancyId:vacancy.id},candidateManager,application.version,now);updateVacancyApplication(workspace,application.id,{vacancyId:other.id},candidateManager,application.version,now);assert.equal(application.sourceVacancySnapshot,null);assert.equal(application.vacancySnapshot!.id,other.id);assert.equal(application.vacancyVersion,other.liveVersion);
});


test('vacancies: every published board function requires recorded appointment even when its optional flag is false',()=>{
 const {workspace,vacancy}=fixture({category:'Bestuur',requiresAppointment:false}),application=receive(workspace,vacancy.id);
 updateVacancyApplication(workspace,application.id,{status:'agreed'},candidateManager,application.version,now);
 assert.equal(vacancyRequiresAppointment(vacancy.live,application.vacancySnapshot,application.sourceVacancySnapshot),true);
 assert.throws(()=>completeVacancyPlacement(workspace,application.id,{personId:'fixture-board-person',startDate:'2026-12-14',appointmentConfirmed:false},candidateManager,now),/benoeming/);
 assert.equal(vacancy.filled,0);assert.equal(application.status,'agreed');assert.equal(workspace.onboarding.length,0);
 completeVacancyPlacement(workspace,application.id,{personId:'fixture-board-person',startDate:'2026-12-14',appointmentConfirmed:true},candidateManager,now);
 assert.equal(application.status,'started');assert.equal(vacancy.filled,1);
});
test('vacancies: an original board application retains its appointment condition after deliberate relinking to another published role',()=>{
 const {workspace,vacancy}=fixture({category:'Bestuur',requiresAppointment:false}),application=receive(workspace,vacancy.id);
 const other=createVacancy(workspace,vacancyContentFixture({category:'Jeugd',requiresAppointment:false}),publisher,now);publishVacancy(workspace,other.id,publisher,'',now);
 updateVacancyApplication(workspace,application.id,{vacancyId:other.id,status:'agreed'},candidateManager,application.version,now);
 assert.equal(application.vacancySnapshot!.category,'Jeugd');assert.equal(application.sourceVacancySnapshot!.category,'Bestuur');
 assert.equal(vacancyRequiresAppointment(other.live,application.vacancySnapshot,application.sourceVacancySnapshot),true);
 assert.throws(()=>completeVacancyPlacement(workspace,application.id,{personId:'fixture-relinked-board-person',startDate:'2026-12-14',appointmentConfirmed:false},candidateManager,now),/benoeming/);
 assert.equal(other.filled,0);assert.equal(application.status,'agreed');
 completeVacancyPlacement(workspace,application.id,{personId:'fixture-relinked-board-person',startDate:'2026-12-14',appointmentConfirmed:true},candidateManager,now);assert.equal(application.status,'started');
});
test('vacancies: an unpublished future board draft cannot introduce an appointment condition into an existing non-board placement',()=>{
 const {workspace,vacancy}=fixture({category:'Jeugd',requiresAppointment:false}),application=receive(workspace,vacancy.id);
 updateVacancyApplication(workspace,application.id,{status:'agreed'},candidateManager,application.version,now);
 saveVacancy(workspace,vacancy.id,{...vacancyContent(vacancy),category:'Bestuur',requiresAppointment:true},editor,vacancy.version,now);
 assert.equal(vacancy.category,'Bestuur');assert.equal(vacancy.live!.category,'Jeugd');
 assert.equal(vacancyRequiresAppointment(vacancy.live,application.vacancySnapshot,application.sourceVacancySnapshot),false);
 completeVacancyPlacement(workspace,application.id,{personId:'fixture-published-youth-person',startDate:'2026-12-14',appointmentConfirmed:false},candidateManager,now);assert.equal(application.status,'started');
});
