import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {sqlClient} from '../../db';
import type {CmsState} from '../cms/types';
import type {Principal} from './permissions';
import {sponsorWeeklyWindow,sponsorWeeklySlotActive,selectSponsorWeeklyActions} from '../cms/sponsor-weekly-schedule';
import {selectSponsorWeeklyOverview} from '../cms/sponsor-action-overview';
import {renderSponsorWeeklyReminder} from '../cms/sponsor-weekly-template';
import {digestText,readDomainStore,sponsorStaff} from './sponsor-store';
import {workspaceLocks} from './sponsor-access';
import {sendMail} from './mail';
import {env} from './env';

const worker:Principal={id:'sponsor-weekly-scheduler',name:'Wekelijkse sponsoracties',email:'',roleId:'system',teamScoped:false,teams:[],departments:[],grants:[{module:'sponsors',action:'*'}],mfa:false};
const actionSchema=z.object({taskId:z.string().min(1),sponsorId:z.string().min(1),agreementId:z.string().min(1),sponsorName:z.string(),title:z.string(),dueDate:z.string(),status:z.enum(['open','in-progress']),agreementHash:z.string()}).strict();
const pendingProposalSchema=z.object({referenceId:z.string().min(1),kind:z.enum(['proposal','agreement']),sponsorId:z.string().min(1),sponsorName:z.string(),title:z.string(),status:z.enum(['draft','sent','accepted','awaiting-signature','awaiting-club-signature']),dueDate:z.string()}).strict();
const pendingPaymentSchema=z.object({referenceId:z.string().min(1),kind:z.enum(['invoice','unbilled']),sponsorId:z.string().min(1),sponsorName:z.string(),agreementId:z.string().min(1),number:z.string(),title:z.string(),dueDate:z.string(),status:z.enum(['open','unbilled']),amountCents:z.number().int().nonnegative().optional()}).strict();
const snapshotBase=z.object({userId:z.string(),recipient:z.string().email().max(254),recipientName:z.string(),baseUrl:z.string().url(),
 message:z.object({to:z.array(z.string().email()).length(1),subject:z.string().min(1).max(998),text:z.string().min(1),html:z.string().min(1).max(200000),messageId:z.string(),replyTo:z.string().email(),fromAddress:z.string().email()}).strict()
}).strict();
const snapshotSchema=z.discriminatedUnion('version',[
 snapshotBase.extend({version:z.literal(1),actions:z.array(actionSchema).min(1)}),
 snapshotBase.extend({version:z.literal(2),actions:z.array(actionSchema),pendingProposals:z.array(pendingProposalSchema),pendingPayments:z.array(pendingPaymentSchema)})
]).refine(value=>value.actions.length>0||value.version===2&&(value.pendingProposals.length>0||value.pendingPayments.length>0));
type Snapshot=z.infer<typeof snapshotSchema>;
type Account={id:string;name:string;email:string};
export type PersonalSponsorWeeklyReminder={id:string;weekStart:string;createdAt:string;mailStatus:'queued'|'accepted'|'failed'|'cancelled';acceptedAt:string;actions:{taskId:string;sponsorId:string;sponsorName:string;title:string;dueDate:string;status:'open'|'in-progress'}[]};
const messageId=(id:string)=>'sponsor-weekly-'+id;
const iso=(value:unknown)=>value?new Date(value as string|Date).toISOString():'';
const week=(value:unknown)=>value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10);
async function accounts(tx:any,userId?:string):Promise<Account[]>{
 const rows=await tx`select u.id,u.name,u.email from auth_user u join cms_memberships m on m.user_id=u.id join cms_roles r on r.id=m.role_id
  where m.active and not coalesce(u.banned,false) and not r.team_scoped and ${userId?tx`u.id=${userId}`:tx`true`}
  and exists(select 1 from cms_grants g where g.role_id=m.role_id and g.module in ('sponsors','*') and g.action in ('read','manage','*')) order by u.id`;
 return rows.flatMap((row:any)=>{const email=z.string().email().max(254).safeParse(row.email.trim().toLowerCase());return email.success?[{id:row.id,name:row.name,email:email.data}]:[];});
}
async function bump(tx:any){await tx`update cms_domain_revision set version=version+1 where id=true`;}
async function activeSlot(tx:any,window:ReturnType<typeof sponsorWeeklyWindow>){const [schedule]=await tx`select activated_at from cms_sponsor_weekly_reminder_schedule where id=true`;return !!schedule&&sponsorWeeklySlotActive(window,schedule.activated_at);}
async function cancel(tx:any,id:string,reason:string){const changed=await tx`update cms_sponsor_weekly_reminders set status='cancelled',last_error=${reason} where id=${id}::uuid and status not in ('accepted','cancelled') returning id`;if(changed.length)await bump(tx);}

/** Durable deduplication survives multiple workers and worker restarts. */
export async function scheduleSponsorWeeklyReminders(now:Date=new Date()){
 const window=sponsorWeeklyWindow(now);
 await sqlClient().begin(async tx=>{
  const [lock]=await tx`select pg_try_advisory_xact_lock(736497) as owned`;if(!lock.owned)return;
  await workspaceLocks(tx);
  // A crash during the final claim cannot run the worker's catch handler.
  // Reconcile only exhausted expired leases; never reclaim an active send.
  const exhausted=await tx`update cms_jobs set status='failed',lease_until=null,lease_owner=null,last_error='sponsor-weekly-reminder-exhausted'
   where kind='sponsor-weekly-reminder' and status='processing' and lease_until<now() and attempts>=max_attempts returning id,payload`;
  for(const job of exhausted){
   const changed=await tx`update cms_sponsor_weekly_reminders set status='failed',last_error='De automatische verzendpogingen van deze week zijn afgerond zonder bevestiging.'
    where id::text=${String(job.payload?.deliveryId||'')} and status not in ('accepted','cancelled')
    and not exists(select 1 from cms_jobs where id<>${job.id} and kind='sponsor-weekly-reminder' and payload->>'deliveryId'=${String(job.payload?.deliveryId||'')} and status in ('pending','processing')) returning id`;
   if(changed.length)await bump(tx);
  }
  if(!window||!await activeSlot(tx,window))return;
  // A completed empty scan counts too: tasks assigned later wait for next week.
  const run=await tx`insert into cms_sponsor_weekly_reminder_runs(week_start,scanned_at) values (${window.weekStart}::date,${now}) on conflict(week_start) do nothing returning week_start`;
  if(!run.length)return;
  const state=(await readDomainStore(tx,worker)).state;
  for(const account of await accounts(tx)){
   const overview=selectSponsorWeeklyOverview(state,account.id);if(!hasEntries(overview))continue;
   const id=randomUUID(),inserted=await tx`insert into cms_sponsor_weekly_reminders(id,user_id,week_start,actions,pending_proposals,pending_payments,created_at)
    values (${id}::uuid,${account.id},${window.weekStart}::date,${tx.json(overview.actions)},${tx.json(overview.pendingProposals)},${tx.json(overview.pendingPayments)},${now}) on conflict(user_id,week_start) do nothing returning id`;
   if(!inserted.length)continue;
   await tx`insert into cms_jobs(id,operation_id,kind,payload) values (${randomUUID()},${messageId(id)},'sponsor-weekly-reminder',${tx.json({deliveryId:id})}) on conflict(operation_id) do nothing`;
   await bump(tx);
  }
 });
}

/** Only the account's own current-week note is projected, using current assignments. */
export async function readPersonalSponsorWeeklyReminder(tx:any,p:Principal,state:CmsState,now:Date=new Date()):Promise<PersonalSponsorWeeklyReminder|null>{
 const window=sponsorWeeklyWindow(now);if(!window||!sponsorStaff(p))return null;
 const [row]=await tx`select id,week_start,actions,status,created_at,accepted_at from cms_sponsor_weekly_reminders where user_id=${p.id} and week_start=${window.weekStart}::date`;
 if(!row)return null;
 const stored=z.array(actionSchema).safeParse(row.actions);if(!stored.success)return null;
 const current=new Map(selectSponsorWeeklyActions(state,p.id).map(action=>[action.taskId,action]));
 const actions=stored.data.flatMap(action=>{const value=current.get(action.taskId);if(!value)return [];const {taskId,sponsorId,sponsorName,title,dueDate,status}=value;return [{taskId,sponsorId,sponsorName,title,dueDate,status}];});
 if(!actions.length)return null;
 return {id:row.id,weekStart:week(row.week_start),createdAt:iso(row.created_at),mailStatus:row.status,acceptedAt:iso(row.accepted_at),actions};
}

function hasEntries(overview:ReturnType<typeof selectSponsorWeeklyOverview>){return overview.actions.length+overview.pendingProposals.length+overview.pendingPayments.length>0;}
async function context(tx:any,row:any,now:Date){
 const window=sponsorWeeklyWindow(now);
 if(!window||window.weekStart!==week(row.week_start)||!await activeSlot(tx,window)){await cancel(tx,row.id,'Deze wekelijkse herinnering valt buiten de actieve verzendweek.');return null;}
 const [account]=await accounts(tx,row.user_id);
 if(!account){await cancel(tx,row.id,'De gekoppelde medewerker heeft geen actieve toegang of geldig e-mailadres meer.');return null;}
 const state=(await readDomainStore(tx,worker)).state,overview=selectSponsorWeeklyOverview(state,account.id);
 if(!hasEntries(overview)){await cancel(tx,row.id,'Er staan geen sponsoracties, voorstellen of betalingen meer voor je open.');return null;}
 return {account,state,...overview};
}
function frozen(row:any):Snapshot|null{
 if(typeof row.snapshot_bytes!=='string'||digestText(row.snapshot_bytes)!==row.snapshot_hash)return null;
 try{
  const snapshot=snapshotSchema.parse(JSON.parse(row.snapshot_bytes));
  if(snapshot.userId!==row.user_id||snapshot.message.messageId!==messageId(row.id)||snapshot.message.to[0]!==snapshot.recipient||JSON.stringify(snapshot.actions)!==JSON.stringify(z.array(actionSchema).parse(row.actions)))return null;
  if(snapshot.version===2&&(JSON.stringify(snapshot.pendingProposals)!==JSON.stringify(z.array(pendingProposalSchema).parse(row.pending_proposals))||JSON.stringify(snapshot.pendingPayments)!==JSON.stringify(z.array(pendingPaymentSchema).parse(row.pending_payments))))return null;
  return snapshot;
 }catch{return null;}
}
async function validateFrozen(tx:any,row:any,current:NonNullable<Awaited<ReturnType<typeof context>>>,now:Date){
 const snapshot=frozen(row),config=env();
 if(!snapshot){await cancel(tx,row.id,'De vastgelegde herinnering kon niet veilig worden gecontroleerd.');return null;}
 // Keep the entire provider retry inside its idempotency window, even following
 // an uncertain commit or a process crash immediately after API acceptance.
 if(now.getTime()-new Date(row.first_attempt_at).getTime()>=23*3600000){await cancel(tx,row.id,'De veilige herhaaltermijn van deze wekelijkse e-mail is verstreken.');return null;}
 const byId=new Map(current.actions.map(action=>[action.taskId,action]));
 const proposals=new Map(current.pendingProposals.map(value=>[value.kind+':'+value.referenceId,value]));
 const payments=new Map(current.pendingPayments.map(value=>[value.kind+':'+value.referenceId,value]));
 const same=snapshot.recipient===current.account.email&&snapshot.recipientName===current.account.name&&snapshot.baseUrl===config.APP_BASE_URL&&snapshot.message.fromAddress===config.MAIL_FROM&&snapshot.message.replyTo===config.MAIL_FROM
  &&snapshot.actions.every(action=>JSON.stringify(action)===JSON.stringify(byId.get(action.taskId)))
  &&(snapshot.version===1||snapshot.pendingProposals.every(value=>JSON.stringify(value)===JSON.stringify(proposals.get(value.kind+':'+value.referenceId)))&&snapshot.pendingPayments.every(value=>JSON.stringify(value)===JSON.stringify(payments.get(value.kind+':'+value.referenceId))));
 if(!same){await cancel(tx,row.id,'De ontvanger of een vastgelegde sponsoractie is gewijzigd.');return null;}
 return snapshot;
}

/** Freeze before the first network call; failed retries reuse exact bytes/key. */
export async function deliverSponsorWeeklyReminder(deliveryId:string,now:Date=new Date()){
 if(!z.string().uuid().safeParse(deliveryId).success)return;
 const sql=sqlClient();try{
  await sql.begin(async tx=>{
   await workspaceLocks(tx);const [row]=await tx`select * from cms_sponsor_weekly_reminders where id=${deliveryId}::uuid`;
   if(!row||['accepted','cancelled'].includes(row.status))return;
   const current=await context(tx,row,now);if(!current)return;
   if(row.first_attempt_at){await validateFrozen(tx,row,current,now);return;}
   const config=env();
   const rendered=renderSponsorWeeklyReminder({recipientName:current.account.name,weekStart:week(row.week_start),actions:current.actions,pendingProposals:current.pendingProposals,pendingPayments:current.pendingPayments,baseUrl:config.APP_BASE_URL},current.state.sponsorship!.settings.weeklyActionReminderTemplate);
   const snapshot=snapshotSchema.parse({version:2,userId:row.user_id,recipient:current.account.email,recipientName:current.account.name,baseUrl:config.APP_BASE_URL,actions:current.actions,pendingProposals:current.pendingProposals,pendingPayments:current.pendingPayments,
    message:{...rendered,to:[current.account.email],messageId:messageId(row.id),replyTo:config.MAIL_FROM,fromAddress:config.MAIL_FROM}});
   const bytes=JSON.stringify(snapshot);
   await tx`update cms_sponsor_weekly_reminders set actions=${tx.json(current.actions)},pending_proposals=${tx.json(current.pendingProposals)},pending_payments=${tx.json(current.pendingPayments)},snapshot_bytes=${bytes},snapshot_hash=${digestText(bytes)},first_attempt_at=${now},status='queued',last_error='' where id=${deliveryId}::uuid`;
   await bump(tx);
  });
  await sql.begin(async tx=>{
   await workspaceLocks(tx);const [row]=await tx`select * from cms_sponsor_weekly_reminders where id=${deliveryId}::uuid`;
   if(!row||['accepted','cancelled'].includes(row.status))return;
   const current=await context(tx,row,now);if(!current)return;
   const snapshot=await validateFrozen(tx,row,current,now);if(!snapshot)return;
   await sendMail(snapshot.message);
   await tx`update cms_sponsor_weekly_reminders set status='accepted',accepted_at=${now},last_error='' where id=${deliveryId}::uuid`;
   await bump(tx);
  });
 }catch(error){
  await sql.begin(async tx=>{await workspaceLocks(tx);const changed=await tx`update cms_sponsor_weekly_reminders set status='failed',last_error='De e-mail is nog niet door de e-maildienst bevestigd. De worker probeert dezelfde herinnering opnieuw.' where id=${deliveryId}::uuid and status not in ('accepted','cancelled') returning id`;if(changed.length)await bump(tx);});
  throw error;
 }
}
export async function markSponsorWeeklyReminderExhausted(deliveryId:string,jobId:string){
 if(!z.string().uuid().safeParse(deliveryId).success)return;
 await sqlClient().begin(async tx=>{await workspaceLocks(tx);
  const changed=await tx`update cms_sponsor_weekly_reminders set status='failed',last_error='De automatische verzendpogingen van deze week zijn afgerond zonder bevestiging.'
   where id=${deliveryId}::uuid and status not in ('accepted','cancelled')
   and exists(select 1 from cms_jobs where id=${jobId} and kind='sponsor-weekly-reminder' and payload->>'deliveryId'=${deliveryId})
   and not exists(select 1 from cms_jobs where id<>${jobId} and kind='sponsor-weekly-reminder' and payload->>'deliveryId'=${deliveryId} and status in ('pending','processing')) returning id`;
  if(changed.length)await bump(tx);
 });
}
