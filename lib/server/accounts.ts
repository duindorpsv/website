import {sqlClient} from '../../db/index';
import {getAuth} from './auth';
import {actorPrincipal,authorize,type Principal} from './permissions';
import {CmsError} from './errors';
import {z} from 'zod';
import {explicitPersonalBoardRoles,personalBoardRoles} from './personal-board-role';
const accountInput=z.object({name:z.string().min(1).max(120),email:z.string().email(),roleId:z.string().min(1),teamIds:z.array(z.string()).max(100).default([]),departments:z.array(z.object({id:z.string(),kind:z.enum(['contact','registration','request'])})).max(100).default([])}).strict();
async function assignable(p:Principal,roleId:string,teams:string[],departments:{id:string;kind:string}[],sql:any=sqlClient()) {
 const [role]=await sql`select id,team_scoped from cms_roles where id=${roleId}`;
 if(!role)throw new CmsError('role','Kies een bestaande rol.',422);
 if(p.roleId==='admin')return;
 const grants=await sql`select module,action from cms_grants where role_id=${roleId}`;
 if(roleId==='admin'||grants.some((g:{module:string;action:string})=>!p.grants.some(own=>(own.module==='*'||own.module===g.module)&&(own.action==='*'||own.action===g.action))))throw new CmsError('forbidden','Je kunt geen rol met uitgebreidere rechten toekennen.',403);
 if(p.teamScoped&&(!role.team_scoped||teams.some(t=>!p.teams.includes(t))))throw new CmsError('forbidden','Je kunt alleen je eigen teams toekennen.',403);
 if(departments.some(d=>!p.departments.some(own=>own.id===d.id&&own.kind===d.kind)))throw new CmsError('forbidden','Je kunt alleen je eigen formulierafdelingen toekennen.',403);
}
export async function invite(p:Principal,value:unknown){authorize(p,'users','manage');const body=accountInput.parse(value),sql=sqlClient();await assignable(p,body.roleId,body.teamIds,body.departments);if(body.roleId==='admin'&&p.roleId!=='admin')throw new CmsError('forbidden','Alleen een volledige beheerder kan beheerders uitnodigen.',403);const [role]=await sql`select id from cms_roles where id=${body.roleId}`;if(!role)throw new CmsError('role','Kies een bestaande rol.');const result=await getAuth().api.createUser({body:{email:body.email,name:body.name,password:crypto.randomUUID()+crypto.randomUUID(),role:body.roleId==='admin'?'admin':'user'}});await sql.begin(async tx=>{await tx`insert into cms_memberships(user_id,role_id) values (${result.user.id},${body.roleId})`;for(const id of body.teamIds)await tx`insert into cms_user_teams(user_id,team_id) values (${result.user.id},${id})`;for(const d of body.departments)await tx`insert into cms_user_departments(user_id,department_id,kind) values (${result.user.id},${d.id},${d.kind})`;await tx`insert into cms_audit(id,actor_id,action,record_id,request_id) values (${crypto.randomUUID()},${p.id},'account-invite',${result.user.id},${crypto.randomUUID()})`;});await getAuth().api.notifyAccountAccess({body:{email:body.email}});return {id:result.user.id,status:'welcome-mail-queued'};}
export async function changeAccount(p:Principal,id:string,value:unknown){
 authorize(p,'users','manage');
 const body=z.object({expectedVersion:z.number().int(),active:z.boolean(),roleId:z.string(),boardRole:z.enum(personalBoardRoles).nullable().optional(),teamIds:z.array(z.string()).default([]),departments:z.array(z.object({id:z.string(),kind:z.enum(['contact','registration','request'])})).default([])}).strict().parse(value);
 const sql=sqlClient();
 await sql.begin(async tx=>{
  await tx`select pg_advisory_xact_lock(736403)`;
  await tx`select pg_advisory_xact_lock(736402)`;
  const actor=await actorPrincipal(p.id,tx);
  authorize(actor,'users','manage');
  if(body.roleId==='admin'&&actor.roleId!=='admin')throw new CmsError('forbidden','Alleen een volledige beheerder kan beheerders toekennen.',403);
  await assignable(actor,body.roleId,body.teamIds,body.departments,tx);
  const [old]=await tx`select m.*,exists(select 1 from auth_user u where u.id=m.user_id and u.supabase_user_id is not null and coalesce(u.banned,false)=false) as can_authenticate from cms_memberships m where m.user_id=${id} for update`;
  if(!old)throw new CmsError('missing','Account niet gevonden.',404);
  if(old.role_id==='admin'&&actor.roleId!=='admin')throw new CmsError('forbidden','Alleen een volledige beheerder kan dit account wijzigen.',403);
  if(old.version!==body.expectedVersion)throw new CmsError('conflict','Dit account is ondertussen gewijzigd.',409);
  const previousBoardRole=old.board_role??null,boardRole=body.boardRole===undefined?previousBoardRole:body.boardRole;
  if(boardRole!==previousBoardRole&&(actor.roleId!=='admin'||actor.teamScoped))throw new CmsError('personal-board-admin','Alleen een volledige beheerder kan persoonlijke bestuursrollen wijzigen.',403);
  if(boardRole){
   const [role]=await tx`select team_scoped from cms_roles where id=${body.roleId}`;
   if(role.team_scoped)throw new CmsError('board-role-scope','Een persoonlijke bestuursrol vereist een clubbrede toegangsrol. Verwijder eerst de bestuursrol om een teamrol toe te kennen.',422);
   const [person]=await tx`select r.id from cms_person_accounts a join cms_records r on r.id=a.person_id left join cms_directory_profiles dp on dp.person_id=r.id where a.user_id=${id} and r.module='people' and r.deleted_at is null and coalesce(dp.data->>'status','active')!='archived'`;
   if(!person)throw new CmsError('board-role-person','Koppel dit account eerst aan een actieve persoon in het personenregister.',422);
   const grants=await tx<{module:string;action:string}[]>`select module,action from cms_grants where role_id=${body.roleId}`;
   if(explicitPersonalBoardRoles(grants).some(role=>role!==boardRole))throw new CmsError('board-role-conflict','De toegangsrol bevat al een andere bestuursrol. Kies een passende toegangsrol voordat je deze persoonlijke bestuursrol toekent.',422);
  }
  if(old.role_id==='admin'&&old.active&&old.can_authenticate&&(!body.active||body.roleId!=='admin')){
   const [count]=await tx`select count(*)::int as count from cms_memberships m join auth_user u on u.id=m.user_id where role_id='admin' and active=true and u.supabase_user_id is not null and coalesce(u.banned,false)=false`;
   if(count.count<=1)throw new CmsError('last-admin','Het laatste actieve beheerdersaccount moet behouden blijven.',409);
  }
  if(id===actor.id&&body.roleId!==old.role_id)throw new CmsError('self-role','Wijzig je eigen rol niet via accountbeheer.',403);
  await tx`update cms_memberships set active=${body.active},role_id=${body.roleId},board_role=${boardRole},version=version+1 where user_id=${id}`;
  await tx`update auth_user set banned=${!body.active},role=${body.roleId==='admin'?'admin':'user'} where id=${id}`;
  await tx`insert into cms_auth_revocations(user_id,invalid_before) values (${id},now()) on conflict(user_id) do update set invalid_before=now()`;
  await tx`delete from auth_session where user_id=${id}`;
  await tx`delete from cms_auth_login_challenges where user_id=${id}`;
  await tx`delete from cms_auth_email_sessions where user_id=${id}`;
  await tx`delete from cms_user_teams where user_id=${id}`;
  await tx`delete from cms_user_departments where user_id=${id}`;
  for(const team of body.teamIds)await tx`insert into cms_user_teams(user_id,team_id) values (${id},${team})`;
  for(const d of body.departments)await tx`insert into cms_user_departments(user_id,department_id,kind) values (${id},${d.id},${d.kind})`;
  const metadata={roleBefore:old.role_id,roleAfter:body.roleId,boardRoleBefore:previousBoardRole,boardRoleAfter:boardRole,activeBefore:old.active,activeAfter:body.active};
  await tx`insert into cms_audit(id,actor_id,action,record_id,request_id,metadata) values (${crypto.randomUUID()},${actor.id},'account-update',${id},${crypto.randomUUID()},${tx.json(metadata)})`;
 });
}
