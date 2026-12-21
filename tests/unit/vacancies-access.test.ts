import {test} from 'node:test';
import assert from 'node:assert/strict';
import {roleInput} from '../../lib/server/role-input';
import {withVacancyBoardGrants} from '../../lib/server/vacancy-role-grants';
import {grantsWithPersonalBoardRole} from '../../lib/server/personal-board-role';
import {canAccessVacancyApplication,canManageVacancyRecord,canReadVacancyRecord,canPublishVacancyRecord,requireVacancyContent,vacancyScopeHash,type VacancyContext} from '../../lib/server/vacancy-access';
import {emptyVacancyWorkspace,createVacancy,publishVacancy,submitVacancyApplication} from '../../lib/cms/vacancies';
import type {Principal} from '../../lib/server/permissions';
import {vacancyContentFixture,vacancyApplicationFixture,vacancyFixtureTime as now} from '../helpers/vacancies-fixtures';

const actor='fixture-scope-actor',owner='fixture-other-owner',team='fixture-own-team',otherTeam='fixture-other-team',committee='fixture-linked-committee';
function context(grants:Principal['grants'],patch:Partial<Principal>={},committees:string[]=[]):VacancyContext{return {p:{id:actor,name:'Fictieve gebruiker',email:'scope@example.invalid',roleId:'fixture-custom-role',teamScoped:false,teams:[],departments:[],grants,mfa:false,...patch},personId:'fixture-canonical-person',committeeIds:committees,staff:[],teams:[],people:[],committees:[]};}
function records(){const state=emptyVacancyWorkspace();state.access={createUserIds:[owner],manageUserIds:[owner],publishUserIds:[owner],applicationUserIds:[owner]};const vacancy=createVacancy(state,vacancyContentFixture(),owner,now);vacancy.committeeId=committee;vacancy.teamId=team;publishVacancy(state,vacancy.id,owner,'',now);const application=submitVacancyApplication(state,vacancyApplicationFixture({vacancyId:vacancy.id}),now);return {state,vacancy,application};}
const candidate=(action='read')=>({module:'vacancy-applications',action});

test('vacancy authority: explicit personal chair and secretary compose without altering shared grants or role identity',()=>{
 for(const role of ['chair','secretary']){
  const original=[{module:'pages',action:'read'}],snapshot=structuredClone(original),grants=withVacancyBoardGrants(grantsWithPersonalBoardRole(original,role,false),false);
  for(const [module,actions] of Object.entries({vacancies:['read','create','update','manage','publish'],'vacancy-applications':['read','update','manage','mail','privacy']}))for(const action of actions)assert.ok(grants.some(g=>g.module===module&&g.action===action),module+':'+action);
  assert.deepEqual(original,snapshot);assert.ok(grants.some(g=>g.module==='pages'&&g.action==='read'));assert.deepEqual(withVacancyBoardGrants(grants,false),grants,'Composed authority must not duplicate grants');
 }
});
test('vacancy authority: board reader, member, committee, implicit wildcard and team-scoped personal role never invent broad workflow authority',()=>{
 for(const original of [[{module:'board',action:'read'}],[{module:'board',action:'member'}],[{module:'board',action:'committee'}],[{module:'board',action:'*'}],[{module:'*',action:'*'}]])assert.deepEqual(withVacancyBoardGrants(original,false),original);
 assert.deepEqual(withVacancyBoardGrants([{module:'board',action:'chair'}],true),[{module:'board',action:'chair'}]);
 for(const role of ['chair','secretary'])assert.deepEqual(withVacancyBoardGrants(grantsWithPersonalBoardRole([],role,true),true),[]);
});
test('vacancy authority: an existing wildcard remains effective for content, publication and candidates',()=>{
 const {state,vacancy,application}=records(),c=context([{module:'*',action:'*'}]);assert.equal(canManageVacancyRecord(c,vacancy),true);assert.equal(canAccessVacancyApplication(c,state,application),true);assert.doesNotThrow(()=>requireVacancyContent(c,vacancy,'publish'));
});
test('vacancy authority: content management does not grant candidates or publication and ownership alone grants neither',()=>{
 const {state,vacancy,application}=records(),content=context([{module:'vacancies',action:'manage'}]);assert.equal(canManageVacancyRecord(content,vacancy),true);assert.equal(canAccessVacancyApplication(content,state,application),false);assert.throws(()=>requireVacancyContent(content,vacancy,'publish'),(e:any)=>e.status===403);
 vacancy.ownerId=actor;const noRights=context([]);assert.equal(canManageVacancyRecord(noRights,vacancy),false);assert.equal(canAccessVacancyApplication(noRights,state,application),false);
});
test('vacancy authority: explicit candidate grant still requires assignment, ownership, replacement or current committee membership',()=>{
 const {state,vacancy,application}=records(),c=context([candidate()]);assert.equal(canAccessVacancyApplication(c,state,application),false);
 application.assigneeId=actor;assert.equal(canAccessVacancyApplication(c,state,application),true);application.assigneeId=owner;
 vacancy.ownerId=actor;assert.equal(canAccessVacancyApplication(c,state,application),true);vacancy.ownerId=owner;
 vacancy.backupId=actor;assert.equal(canAccessVacancyApplication(c,state,application),true);vacancy.backupId='';
 assert.equal(canAccessVacancyApplication(context([candidate()],{},[committee]),state,application),true);assert.equal(canAccessVacancyApplication(context([candidate()],{},['fixture-unrelated-committee']),state,application),false);
});
test('vacancy authority: a reader cannot mutate a dossier and a grant without involvement cannot read one',()=>{
 const {state,application}=records();application.assigneeId=actor;
 assert.equal(canAccessVacancyApplication(context([candidate('read')]),state,application,'read'),true);assert.equal(canAccessVacancyApplication(context([candidate('read')]),state,application,'update'),false);
 application.assigneeId=owner;assert.equal(canAccessVacancyApplication(context([candidate('update')]),state,application,'read'),false);
});
test('vacancy authority: global candidate manager does not gain content management',()=>{
 const {state,vacancy,application}=records(),c=context([candidate('manage')]);assert.equal(canAccessVacancyApplication(c,state,application),true);assert.equal(canManageVacancyRecord(c,vacancy),false);assert.equal(canReadVacancyRecord(c,vacancy),false);
});
test('vacancy authority: team scope fences every candidate path, including wildcard, matching assignee and committee',()=>{
 const {state,vacancy,application}=records();application.assigneeId=actor;
 for(const grants of [[{module:'*',action:'*'}],[candidate('manage'),candidate('read'),candidate('update')]]){
  const c=context(grants,{teamScoped:true,teams:[otherTeam]},[committee]);assert.equal(canAccessVacancyApplication(c,state,application),false);assert.equal(canManageVacancyRecord(c,vacancy),false);assert.equal(canReadVacancyRecord(c,vacancy),false);
 }
 const scoped=context([candidate('read')],{teamScoped:true,teams:[team]},[committee]);assert.equal(canAccessVacancyApplication(scoped,state,application),true);
 application.vacancyId='';assert.equal(canAccessVacancyApplication(scoped,state,application),false,'A team actor cannot consume unscoped general interest');
});
test('vacancy authority: scope hash is stable for ordering and changes when grants, teams or committee access are revoked',()=>{
 const c=context([candidate('read'),candidate('update')],{teams:[team,otherTeam]},[committee,'fixture-second-committee']),hash=vacancyScopeHash(c);
 assert.equal(vacancyScopeHash({...c,p:{...c.p,grants:[...c.p.grants].reverse(),teams:[...c.p.teams].reverse()},committeeIds:[...c.committeeIds].reverse()}),hash);
 for(const changed of [{...c,p:{...c.p,grants:[candidate('read')]}},{...c,p:{...c.p,teams:[team]}},{...c,committeeIds:[committee]},{...c,personId:'fixture-another-canonical-person'}])assert.notEqual(vacancyScopeHash(changed),hash);
});

test('vacancy role input exposes separate content, candidate, mail and privacy rights with valid dependencies',()=>{
 const base={id:'fixture-vacancy-role',name:'Fictieve vacaturebeheerder',description:'Uitsluitend testrechten',teamScoped:false,expectedVersion:0};
 for(const grants of [[{module:'vacancies',action:'read'},{module:'vacancies',action:'publish'}],[{module:'vacancies',action:'read'},{module:'vacancies',action:'manage'}],[{module:'vacancy-applications',action:'read'},{module:'vacancy-applications',action:'update'},{module:'vacancy-applications',action:'mail'},{module:'vacancy-applications',action:'privacy'}]])assert.equal(roleInput.safeParse({...base,grants}).success,true,JSON.stringify(grants));
 for(const grants of [[{module:'vacancy-applications',action:'mail'}],[{module:'vacancy-applications',action:'read'},{module:'vacancy-applications',action:'publish'}],[{module:'vacancies',action:'settings'}],[{module:'vacancies',action:'mail'}],[{module:'vacancies',action:'privacy'}],[{module:'pages',action:'privacy'}]])assert.equal(roleInput.safeParse({...base,grants}).success,false,JSON.stringify(grants));
});

test('vacancy authority: an independent publisher can approve saved content without editing, while committee and team boundaries remain enforced',()=>{
 const {vacancy}=records(),reviewer=context([{module:'vacancies',action:'read'},{module:'vacancies',action:'publish'}]);assert.equal(canManageVacancyRecord(reviewer,vacancy),false);assert.equal(canPublishVacancyRecord(reviewer,vacancy),true);assert.doesNotThrow(()=>requireVacancyContent(reviewer,vacancy,'publish'));assert.throws(()=>requireVacancyContent(reviewer,vacancy,'manage'),(error:any)=>error.status===403);
 const committeeReviewer=context([...reviewer.p.grants,{module:'board',action:'committee'}]);assert.equal(canPublishVacancyRecord(committeeReviewer,vacancy),false);committeeReviewer.committeeIds=[committee];assert.equal(canPublishVacancyRecord(committeeReviewer,vacancy),true);assert.equal(canPublishVacancyRecord({...reviewer,p:{...reviewer.p,teamScoped:true,teams:[otherTeam]}},vacancy),false);
});
