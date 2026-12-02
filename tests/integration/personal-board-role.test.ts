import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {assertLocalSupabaseTests,authCookies,authPost} from '../helpers/supabase-auth';
import {capturedEmailCode,clearEmailCooldown} from '../helpers/email-code';
import {sqlClient,closeDb} from '../../db';
import {deliverEmailCode,getAuth} from '../../lib/server/auth';
import {actorPrincipal,principal} from '../../lib/server/permissions';
import {explicitBoardRole} from '../../lib/server/board-access';
import {changeAccount} from '../../lib/server/accounts';
import {makeBase,type BoardState} from '../../lib/cms/board';
import {GET as users} from '../../app/api/cms/users/route';
import {PATCH as accountPatch} from '../../app/api/cms/users/[id]/route';
import {GET as boardRead,POST as boardWrite} from '../../app/api/cms/board/route';

assertLocalSupabaseTests();
const sql=sqlClient();after(closeDb);
const base=process.env.APP_BASE_URL!,prefix='personal-board-'+randomUUID();
type Account={id:string;email:string;personId:string;cookie:string};
const request=(path:string,cookie:string,body?:unknown)=>new Request(new URL(path,base),{method:body===undefined?'GET':'PATCH',headers:{cookie,origin:new URL(base).origin,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});

// Deliver only this challenge, rather than relying on which pending mail a
// concurrently running worker happens to claim first.
async function login(account:Account){
 await clearEmailCooldown(account.email);
 const after=Date.now(),response=await authPost('email-code/request',{email:account.email});assert.equal(response.status,200);
 const challengeCookie=authCookies(response),nonce=/duindorp-login=([a-f0-9]{64})/.exec(challengeCookie)?.[1];assert.ok(nonce);
 const operation='login-'+createHash('sha256').update(nonce).digest('hex'),[job]=await sql`select id,payload from cms_jobs where operation_id=${operation}`;assert.ok(job);
 await deliverEmailCode(job.payload,`<${operation}@duindorp.invalid>`);await sql`update cms_jobs set status='done' where id=${job.id}`;
 const signed=await authPost('email-code/verify',{email:account.email,code:await capturedEmailCode(account.email,after)},challengeCookie);assert.equal(signed.status,200);
 account.cookie=authCookies(signed);return account.cookie;
}
async function fixture(roleId='editor'):Promise<Account>{
 const id=randomUUID(),email=prefix+'-'+id+'@example.invalid';
 const {user}=await getAuth().api.createUser({body:{email,name:'000 Persoonlijke bestuursrol '+id,password:randomUUID()+randomUUID(),role:roleId==='admin'?'admin':'user'}});
 await sql`insert into cms_memberships(user_id,role_id) values (${user.id},${roleId})`;
 const [person]=await sql`select person_id from cms_person_accounts where user_id=${user.id}`;assert.ok(person);
 return {id:user.id,email,personId:person.person_id,cookie:''};
}
async function membership(account:Account){const [row]=await sql`select role_id,board_role,active,version from cms_memberships where user_id=${account.id}`;return row;}
async function patch(actor:Account,target:Account,changes:Record<string,unknown>){
 const before=await membership(target),body={expectedVersion:before.version,active:before.active,roleId:before.role_id,teamIds:[],departments:[],...changes};
 return accountPatch(request('/api/cms/users/'+target.id,actor.cookie,body),{params:Promise.resolve({id:target.id})});
}
async function board(account:Account){const response=await boardRead(request('/api/cms/board',account.cookie));assert.equal(response.status,200);return response.json();}
async function listedAccount(actor:Account,id:string){
 for(let offset=0;;){
  const response=await users(request('/api/cms/users?limit=100&offset='+offset,actor.cookie));assert.equal(response.status,200);
  const data=await response.json(),account=data.items.find((row:any)=>row.id===id);
  if(account)return {account,capabilities:data.capabilities};
  assert.ok(data.limit>0,'Pagination must advance');offset+=data.limit;
  assert.ok(offset<data.total,'The account must be present in the paginated users listing');
 }
}

test('personal board authority augments one account without replacing its protected administrator role',async t=>{
 const admin=await fixture('admin');await login(admin);
 const rolesBefore=await sql`select role_id,module,action from cms_grants order by role_id,module,action`;
 await t.test('the sole administrator can add chair authority while the administrator safeguard and session revocation remain effective',async()=>{
  const otherAdmins=await sql`select user_id,active from cms_memberships where role_id='admin' and user_id<>${admin.id}`;
  try{
   await sql`update cms_memberships set active=false where role_id='admin' and user_id<>${admin.id}`;
   const before=await membership(admin),oldCookie=admin.cookie,response=await patch(admin,admin,{boardRole:'chair'});
   assert.equal(response.status,200,JSON.stringify(await response.json()));
   const after=await membership(admin);assert.equal(after.role_id,'admin');assert.equal(after.board_role,'chair');assert.equal(after.active,true);assert.equal(after.version,before.version+1);
   assert.equal((await sql`select role from auth_user where id=${admin.id}`)[0].role,'admin');
   assert.equal(await getAuth().api.getSession({headers:new Headers({cookie:oldCookie})}),null,'Changing authority invalidates the old login session');
   await login(admin);
   const p=await principal(new Headers({cookie:admin.cookie})),fresh=await actorPrincipal(admin.id),workspace=await board(admin);
   assert.equal(p.roleId,'admin');assert.equal(explicitBoardRole(p),'chair');assert.equal(explicitBoardRole(fresh),'chair');
   assert.equal(workspace.actor.id,admin.personId);assert.equal(workspace.actor.userId,admin.id);assert.equal(workspace.actor.role,'chair');assert.equal(workspace.permissions.configure,true);
   assert.equal(workspace.people.find((row:any)=>row.id===admin.personId).role,'chair','Selectable board people use the same personal authority');
   const current=await membership(admin);
   await assert.rejects(changeAccount(p,admin.id,{expectedVersion:current.version,active:false,roleId:'admin',boardRole:'chair',teamIds:[],departments:[]}),(error:any)=>error.code==='last-admin');
   await assert.rejects(changeAccount(p,admin.id,{expectedVersion:current.version,active:true,roleId:'editor',boardRole:'chair',teamIds:[],departments:[]}),(error:any)=>error.code==='last-admin');
   assert.deepEqual(await membership(admin),current);
  }finally{for(const row of otherAdmins)await sql`update cms_memberships set active=${row.active} where user_id=${row.user_id}`;}
  assert.deepEqual(await sql`select role_id,module,action from cms_grants order by role_id,module,action`,rolesBefore,'Personal authority never broadens the shared role grants');
 });
 await t.test('current authority is checked before cached board retries, and removing the personal role revokes the workflow identity',async()=>{
  const before=await board(admin),draft=structuredClone(before.board) as BoardState;
  draft.proposals.push({...makeBase(draft,'proposal'),title:prefix+' eigen concept',kind:'info',summary:'Fictieve interne test',request:'',ownerId:admin.personId,committeeId:'',status:'draft',versions:[]});
  const input={operationId:randomUUID(),expectedVersion:before.version,board:draft};
  const send=()=>boardWrite(new Request(new URL('/api/cms/board',base),{method:'POST',headers:{cookie:admin.cookie,origin:new URL(base).origin,'content-type':'application/json'},body:JSON.stringify(input)}));
  const saved=await send();assert.equal(saved.status,200,JSON.stringify(await saved.json()));assert.equal((await send()).status,200);
  // Simulate an already-open tab while an independent authority change commits.
  // This deliberately keeps the session to test the operation scope hash itself.
  await sql`update cms_memberships set board_role='member' where user_id=${admin.id}`;
  assert.equal((await board(admin)).actor.role,'member');assert.equal((await send()).status,403);
  const removed=await patch(admin,admin,{boardRole:null});assert.equal(removed.status,200);
  assert.equal((await boardRead(request('/api/cms/board',admin.cookie))).status,401);
  await login(admin);const current=await board(admin);assert.equal(current.actor,null);assert.equal(current.permissions.configure,true);
  assert.equal((await send()).status,403,'The administrator keeps configuration access but cannot replay a personal workflow operation');
  assert.equal((await membership(admin)).role_id,'admin');
 });
});

test('personal board assignment is administrator-only, explicit, versioned and limited to eligible canonical club people',async t=>{
 const managerRole=prefix+'-manager',teamRole=prefix+'-team',legacyRole=prefix+'-legacy';
 await sql`insert into cms_roles(id,name,team_scoped) values (${managerRole},'Fictieve gebruikersbeheerder',false),(${teamRole},'Fictieve teamrol',true),(${legacyRole},'Fictieve bestaande bestuursrol',false)`;
 await sql`insert into cms_grants(role_id,module,action) values (${managerRole},'users','read'),(${managerRole},'users','manage'),(${teamRole},'board','read'),(${legacyRole},'board','read'),(${legacyRole},'board','chair')`;
 await sql`insert into cms_grants(role_id,module,action) select ${managerRole},module,action from cms_grants where role_id='editor' on conflict do nothing`;
 const admin=await fixture('admin'),manager=await fixture(managerRole),target=await fixture();await login(admin);await login(manager);
 await t.test('a users manager cannot add or remove a personal board role; omitted fields preserve the stored role',async()=>{
  const denied=await patch(manager,target,{boardRole:'member'});assert.equal(denied.status,403);assert.equal((await membership(target)).board_role,null);
  assert.equal((await patch(admin,target,{boardRole:'member'})).status,200);
  assert.equal((await patch(manager,target,{})).status,200);assert.equal((await membership(target)).board_role,'member');
  const remove=await patch(manager,target,{boardRole:null});assert.equal(remove.status,403);assert.equal((await membership(target)).board_role,'member');
  await login(target);assert.equal((await board(target)).actor.role,'member');assert.equal((await membership(target)).role_id,'editor');
  const listed=await listedAccount(admin,target.id);
  assert.equal(listed.capabilities.managePersonalBoardRoles,true);assert.equal(listed.account.board_role,'member');assert.equal(listed.account.person_active,true);
  const managerList=await users(request('/api/cms/users?limit=100',manager.cookie));assert.equal(managerList.status,200);assert.equal((await managerList.json()).capabilities.managePersonalBoardRoles,false);
  const old=await membership(target),stale=await accountPatch(request('/api/cms/users/'+target.id,admin.cookie,{expectedVersion:old.version-1,active:true,roleId:'editor',teamIds:[],departments:[],boardRole:'chair'}),{params:Promise.resolve({id:target.id})});assert.equal(stale.status,409);assert.deepEqual(await membership(target),old);
 });
 await t.test('a stale administrator principal cannot assign authority after its protected role has been revoked',async()=>{
  const revoked=await fixture('admin');await login(revoked);const stale=await principal(new Headers({cookie:revoked.cookie}));
  await sql`update cms_memberships set role_id=${managerRole} where user_id=${revoked.id}`;
  const before=await membership(target);
  await assert.rejects(changeAccount(stale,target.id,{expectedVersion:before.version,active:true,roleId:'editor',teamIds:[],departments:[],boardRole:'chair'}),(error:any)=>error.code==='personal-board-admin');
  assert.deepEqual(await membership(target),before);
 });
 await t.test('legacy workflow roles continue working, equal personal roles compose, and conflicting roles fail closed',async()=>{
  const legacy=await fixture(legacyRole);await login(legacy);assert.equal((await board(legacy)).actor.role,'chair');
  assert.equal((await patch(admin,legacy,{boardRole:'chair'})).status,200);await login(legacy);assert.equal((await board(legacy)).actor.role,'chair');
  const before=await membership(legacy),conflict=await patch(admin,legacy,{boardRole:'secretary'});assert.equal(conflict.status,422);assert.deepEqual(await membership(legacy),before);
  await sql`update cms_memberships set board_role='secretary' where user_id=${legacy.id}`;
  assert.equal((await boardRead(request('/api/cms/board',legacy.cookie))).status,403,'Inconsistent legacy data never silently chooses one workflow role');
 });
 await t.test('team scope, absent canonical links and inactive persons cannot gain board authority',async()=>{
  const team=await fixture(teamRole),unlinked=await fixture(),archived=await fixture(),deleted=await fixture();
  await sql.begin(async tx=>{await tx`select set_config('duindorp.canonical_account_write','register',true)`;await tx`delete from cms_person_accounts where user_id=${unlinked.id}`;});
  await sql`update cms_directory_profiles set data=jsonb_set(data,'{status}','"archived"'::jsonb) where person_id=${archived.personId}`;
  await sql`update cms_records set deleted_at=now() where id=${deleted.personId}`;
  for(const account of [team,unlinked,archived,deleted]){const before=await membership(account),response=await patch(admin,account,{boardRole:'member'});assert.equal(response.status,422);assert.deepEqual(await membership(account),before);}
  // Invalid scope cannot be made effective even through an out-of-band old row.
  await sql`update cms_memberships set board_role='member' where user_id in (${team.id},${unlinked.id},${archived.id},${deleted.id})`;
  for(const account of [team,unlinked,archived,deleted]){await login(account);assert.equal((await boardRead(request('/api/cms/board',account.cookie))).status,403);}
  const before=await membership(target),switchTeam=await patch(admin,target,{roleId:teamRole});assert.equal(switchTeam.status,422);assert.deepEqual(await membership(target),before,'Omitting boardRole cannot carry personal authority into a team-scoped role');
  assert.equal((await patch(admin,target,{roleId:teamRole,boardRole:null})).status,200);
 });
 await t.test('inactive membership and banned auth users are rejected even with a stored valid personal role',async()=>{
  const inactive=await fixture(),banned=await fixture();
  for(const account of [inactive,banned]){assert.equal((await patch(admin,account,{boardRole:'member'})).status,200);await login(account);assert.equal((await board(account)).actor.role,'member');}
  await sql`update cms_memberships set active=false where user_id=${inactive.id}`;await sql`update auth_user set banned=true where id=${banned.id}`;
  assert.equal((await boardRead(request('/api/cms/board',inactive.cookie))).status,403);
  assert.equal((await boardRead(request('/api/cms/board',banned.cookie))).status,401,'Banned accounts no longer have an authenticated app session');
  for(const account of [inactive,banned])await assert.rejects(actorPrincipal(account.id),(error:any)=>error.code==='forbidden');
 });
});
