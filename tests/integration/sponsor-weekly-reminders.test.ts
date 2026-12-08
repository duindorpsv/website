import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {randomUUID} from 'node:crypto';
import postgres from 'postgres';
import {sqlClient,closeDb} from '../../db';
import {databaseOptions} from '../../lib/server/database-config';
import {getAuth} from '../../lib/server/auth';
import {actorPrincipal} from '../../lib/server/permissions';
import {digestText,readDomainStore} from '../../lib/server/sponsor-store';
import {scheduleSponsorWeeklyReminders,deliverSponsorWeeklyReminder,readPersonalSponsorWeeklyReminder,markSponsorWeeklyReminderExhausted} from '../../lib/server/sponsor-weekly-reminders';
import {sponsorWeeklyWindow} from '../../lib/cms/sponsor-weekly-schedule';
import {queueSponsorReminder} from '../../lib/server/sponsor-reminders';
import type {Sponsor,SponsorAgreement,SponsorInvoice,SponsorTask} from '../../lib/cms/sponsorship-types';
import {assertLocalSupabaseTests} from '../helpers/supabase-auth';

assertLocalSupabaseTests();
let sql=sqlClient();const inspection=postgres(process.env.MIGRATION_DATABASE_URL||process.env.DATABASE_URL!,databaseOptions(1));
after(async()=>{await inspection.end();await closeDb();});

test('weekly personal sponsor reminders keep a durable calendar slot, private note and exact retry intent',{timeout:120000},async t=>{
 const originalFetch=globalThis.fetch,requests:{key:string;body:string}[]=[],users:string[]=[],tasks:string[]=[],companyIds:string[]=[],otherJobs:string[]=[];let reject=false;
 globalThis.fetch=async(input,init)=>{
  if(String(input).startsWith(process.env.TEST_MAIL_API_URL!)&&init?.method==='POST'){
   requests.push({key:new Headers(init.headers).get('Idempotency-Key')!,body:String(init.body)});
   return reject?new Response('{}',{status:503}):Response.json({id:randomUUID()});
  }
  return originalFetch(input,init);
 };
 t.after(async()=>{
  globalThis.fetch=originalFetch;
  if(tasks.length)await sql`update cms_sponsor_records set data=jsonb_set(data,'{status}','"done"'::jsonb) where id in ${sql(tasks)}`;
  if(companyIds.length)await sql`update cms_sponsor_companies set data=data||${sql.json({deletedAt:new Date().toISOString()})} where id in ${sql(companyIds)} and coalesce(data->>'deletedAt','')=''`;
  if(users.length)await sql`update cms_memberships set active=false where user_id in ${sql(users)}`;
  if(users.length)await sql`update cms_jobs set status='cancelled',lease_owner=null,lease_until=null where kind='sponsor-weekly-reminder' and payload->>'deliveryId' in (select id::text from cms_sponsor_weekly_reminders where user_id in ${sql(users)})`;
  if(otherJobs.length)await sql`update cms_jobs set status='cancelled',lease_owner=null,lease_until=null where id in ${sql(otherJobs)}`;
 });
 const [{activated_at:activation}]=await sql`select activated_at from cms_sponsor_weekly_reminder_schedule where id=true`;
 const future=new Date(new Date(activation).getTime()+14*86400000);future.setUTCHours(15,0,0,0);const first=sponsorWeeklyWindow(future);assert.ok(first);
 let next=Date.parse(first.scheduledAt);const slot=()=>{const value=new Date(next);next+=7*86400000;return value;};
 // Recalculate local noon for each week: the sequence crosses summer/winter DST.
 const atNoon=()=>{const value=slot();value.setUTCHours(15,0,0,0);return new Date(sponsorWeeklyWindow(value)!.scheduledAt);};
 async function account(){const {user}=await getAuth().api.createUser({body:{email:'weekly-'+randomUUID()+'@example.invalid',name:'Fictief commissielid',password:randomUUID()+randomUUID()}});users.push(user.id);await sql`insert into cms_memberships(user_id,role_id) values (${user.id},'sponsorcommissie')`;return user;}
 async function fixture(owner?:Awaited<ReturnType<typeof account>>){
  owner??=await account();
  const now=new Date().toISOString(),sponsorId=randomUUID(),agreementId=randomUUID();
  const company:Sponsor={id:sponsorId,name:'Fictieve sponsor '+sponsorId,companyNumber:'12345678',vatNumber:'',address:'Teststraat 1',postalCode:'1234 AB',city:'Teststad',email:'sponsor@example.invalid',phone:'',website:'',description:'',logoUrl:'',ownerId:owner.id,stage:'active',notes:'',publicProfile:{name:'Fictief',description:'',website:'',logoUrl:''},publicEnabled:false,publicFrom:'',publicUntil:'',createdAt:now,updatedAt:now,demo:false};
  const snapshot={name:'Fictieve bevestigde afspraak',sponsorName:company.name,sponsorAddress:'Teststraat 1',sponsorEmail:company.email,season:'2026–2027',startDate:'2026-08-01',endDate:'2035-07-31',paymentTerms:'',terms:'',lines:[],discountCents:0,capturedAt:now},bytes=JSON.stringify(snapshot),hash=digestText(bytes);
  const agreement:SponsorAgreement={id:agreementId,sponsorId,proposalId:randomUUID(),number:'WEEK-'+agreementId,version:1,status:'signed',snapshot,documentHash:hash,signatures:[],createdAt:now,signedAt:now};
  await sql`insert into cms_sponsor_companies(id,data) values (${sponsorId},${sql.json(company)})`;
  companyIds.push(sponsorId);
  await sql`insert into cms_sponsor_records(id,kind,sponsor_id,data,snapshot_bytes) values (${agreementId},'agreements',${sponsorId},${sql.json(agreement)},${bytes})`;
  await sql`insert into cms_sponsor_documents(agreement_id,sponsor_id,snapshot_bytes,document_hash,document_version) values (${agreementId},${sponsorId},${bytes},${hash},1)`;
  const invoice:SponsorInvoice={id:randomUUID(),sponsorId,agreementId,number:'WEEK-INV-'+agreementId,issueDate:'2026-12-01',dueDate:'2026-12-08',status:'paid',lines:[],discountCents:0,totalCents:0,paidAt:now,paymentMethod:'manual',createdAt:now};
  await sql`insert into cms_sponsor_records(id,kind,sponsor_id,data) values (${invoice.id},'invoices',${sponsorId},${sql.json(invoice)})`;
  const action:SponsorTask={id:randomUUID(),sponsorId,agreementId,title:'Fictief sponsorbord plaatsen',kind:'board',status:'open',ownerId:owner.id,dueDate:'2027-01-08',note:'Een interne notitie die niet in de e-mail hoort.',proofUrl:'',visibleToSponsor:true,createdAt:now,completedAt:''};
  await sql`insert into cms_sponsor_records(id,kind,sponsor_id,data) values (${action.id},'tasks',${sponsorId},${sql.json(action)})`;tasks.push(action.id);
  return {owner,company,agreement,invoice,action};
 }
 async function intent(userId:string,now:Date){const [row]=await sql`select * from cms_sponsor_weekly_reminders where user_id=${userId} and week_start=${sponsorWeeklyWindow(now)!.weekStart}::date`;return row;}
 async function changeTask(id:string,value:Record<string,unknown>){await sql`update cms_sponsor_records set data=data||${sql.json(value as any)} where id=${id}`;}
 async function note(userId:string,now:Date){return sql.begin(async tx=>{const p=await actorPrincipal(userId,tx),state=(await readDomainStore(tx,p)).state;return readPersonalSponsorWeeklyReminder(tx,p,state,now);});}

 await t.test('installation skips old slots; before Monday noon never creates a scan or mail',async()=>{
  const f=await fixture(),beforeActivation=new Date(new Date(activation).getTime()-7*86400000);beforeActivation.setUTCHours(15,0,0,0);
  await scheduleSponsorWeeklyReminders(beforeActivation);assert.equal(await intent(f.owner.id,beforeActivation),undefined);
  const now=atNoon(),before=new Date(now.getTime()-1);await scheduleSponsorWeeklyReminders(before);
  assert.equal((await sql`select id from cms_sponsor_weekly_reminders where user_id=${f.owner.id}`).length,0);
  assert.equal((await sql`select week_start from cms_sponsor_weekly_reminder_runs where week_start=${sponsorWeeklyWindow(now)!.weekStart}::date`).length,0);
  await changeTask(f.action.id,{status:'done'});
 });
 await t.test('task reminders use the weekly schedule automatically and keep intentional manual sends',async()=>{
  const f=await fixture();await changeTask(f.action.id,{dueDate:'2000-01-01'});
  await sql.begin(async tx=>{const p=await actorPrincipal(f.owner.id,tx),state=(await readDomainStore(tx,p)).state;await queueSponsorReminder(tx,state,'task-'+f.action.id);});
  assert.equal((await sql`select id from cms_sponsor_deliveries where reference_id=${f.action.id} and kind='task'`).length,0);
  const operation=randomUUID();
  await sql.begin(async tx=>{const p=await actorPrincipal(f.owner.id,tx),state=(await readDomainStore(tx,p)).state;await queueSponsorReminder(tx,state,'task-'+f.action.id,operation);await queueSponsorReminder(tx,state,'task-'+f.action.id,operation);});
  const deliveries=await sql`select id,user_id from cms_sponsor_deliveries where reference_id=${f.action.id} and kind='task'`;assert.equal(deliveries.length,1);assert.equal(deliveries[0].user_id,f.owner.id);
  const [job]=await sql`select id from cms_jobs where kind='sponsor-notification' and payload->>'deliveryId'=${deliveries[0].id}`;assert.ok(job);otherJobs.push(job.id);await changeTask(f.action.id,{status:'done'});
 });
 await t.test('an empty weekly scan is final; new Tuesday work waits for next Monday',async()=>{
  const owner=await account(),now=atNoon();await scheduleSponsorWeeklyReminders(now);assert.equal(await intent(owner.id,now),undefined);
  const f=await fixture(owner);await scheduleSponsorWeeklyReminders(new Date(now.getTime()+86400000));assert.equal(await intent(owner.id,now),undefined);
  const following=atNoon();await scheduleSponsorWeeklyReminders(following);assert.ok(await intent(owner.id,following));
  await changeTask(f.action.id,{status:'done'});
 });
 await t.test('concurrent scans and a database-client restart keep one personal intent/job',async()=>{
  const f=await fixture(),other=await fixture(),now=atNoon();
  await Promise.all([scheduleSponsorWeeklyReminders(now),scheduleSponsorWeeklyReminders(now),scheduleSponsorWeeklyReminders(now)]);
  let row=await intent(f.owner.id,now);assert.ok(row);assert.equal(row.status,'queued');assert.equal(row.snapshot_bytes,null);
  assert.equal((await sql`select id from cms_jobs where operation_id=${'sponsor-weekly-'+row.id}`).length,1);
  await closeDb();sql=sqlClient();await scheduleSponsorWeeklyReminders(new Date(now.getTime()+2*86400000));row=await intent(f.owner.id,now);
  assert.equal((await sql`select id from cms_sponsor_weekly_reminders where user_id=${f.owner.id} and week_start=${sponsorWeeklyWindow(now)!.weekStart}::date`).length,1);
  const personal=await note(f.owner.id,now);assert.ok(personal);assert.deepEqual(personal.actions.map(a=>a.taskId),[f.action.id]);assert.ok(!JSON.stringify(personal).includes(other.action.id));assert.ok(!JSON.stringify(personal).includes('snapshot_bytes'));
  const before=requests.length;await deliverSponsorWeeklyReminder(row.id,now);await deliverSponsorWeeklyReminder(row.id,now);
  assert.equal(requests.length,before+1);const mail=JSON.parse(requests.at(-1)!.body);assert.match(mail.text,/• Fictieve sponsor/);assert.ok(!mail.text.includes(other.company.name));assert.ok(!mail.text.includes(f.action.note));assert.match(mail.html,/<ul[^>]*>[\s\S]*<li/);
  row=await intent(f.owner.id,now);assert.equal(row.status,'accepted');assert.ok(row.first_attempt_at);assert.ok(row.accepted_at);assert.equal((await note(f.owner.id,now))?.mailStatus,'accepted');
  await markSponsorWeeklyReminderExhausted(row.id,(await sql`select id from cms_jobs where operation_id=${'sponsor-weekly-'+row.id}`)[0].id);assert.equal((await intent(f.owner.id,now)).status,'accepted');
  await changeTask(f.action.id,{status:'done'});assert.equal(await note(f.owner.id,now),null);await changeTask(other.action.id,{status:'done'});
 });
 await t.test('provider failures keep frozen bytes, key and sender across client restarts and template edits',async()=>{
  const f=await fixture(),now=atNoon();await scheduleSponsorWeeklyReminders(now);let row=await intent(f.owner.id,now);assert.ok(row);
  reject=true;const before=requests.length;await assert.rejects(deliverSponsorWeeklyReminder(row.id,now),/niet geaccepteerd/);row=await intent(f.owner.id,now);assert.equal(row.status,'failed');assert.ok(row.first_attempt_at);const bytes=row.snapshot_bytes;
  const [settings]=await sql`select * from cms_sponsor_records where id='sponsor-settings'`;assert.ok(settings,'The template is actually changed between attempts');
  try{
   await sql`update cms_sponsor_records set data=jsonb_set(data,'{weeklyActionReminderTemplate}',${sql.json({subject:'Een gewijzigd onderwerp',intro:'Gewijzigde tekst',closing:'Andere afsluiting'})}) where id='sponsor-settings'`;
   await closeDb();sql=sqlClient();reject=false;await deliverSponsorWeeklyReminder(row.id,new Date(now.getTime()+3600000));
  }finally{await sql`update cms_sponsor_records set data=${sql.json(settings.data)} where id='sponsor-settings'`;reject=false;}
  assert.equal(requests.length,before+2);assert.deepEqual(requests[before],requests[before+1]);assert.equal((await intent(f.owner.id,now)).snapshot_bytes,bytes);assert.equal((await intent(f.owner.id,now)).status,'accepted');
  await changeTask(f.action.id,{status:'done'});
 });
 await t.test('pre-send completion or removal never sends an empty or stale email',async()=>{
  for(const change of ['done','owner','deleted']){
   const f=await fixture(),now=atNoon();await scheduleSponsorWeeklyReminders(now);const row=await intent(f.owner.id,now);assert.ok(row);const before=requests.length;
   if(change==='done')await changeTask(f.action.id,{status:'done'});
   if(change==='owner')await changeTask(f.action.id,{ownerId:''});
   if(change==='deleted')await sql`update cms_sponsor_companies set data=data||${sql.json({deletedAt:new Date().toISOString()})} where id=${f.company.id}`;
   await deliverSponsorWeeklyReminder(row.id,now);assert.equal(requests.length,before);assert.equal((await intent(f.owner.id,now)).status,'cancelled');assert.equal(await note(f.owner.id,now),null);await changeTask(f.action.id,{status:'done'});
  }
 });
 await t.test('frozen sends cancel on ownership, completion, email, membership, source or rights change',async()=>{
  for(const change of ['owner','done','email','inactive','banned','rights','source']){
   const f=await fixture(),now=atNoon();await scheduleSponsorWeeklyReminders(now);const row=await intent(f.owner.id,now);reject=true;await assert.rejects(deliverSponsorWeeklyReminder(row.id,now));reject=false;const before=requests.length;
   if(change==='owner')await changeTask(f.action.id,{ownerId:''});
   if(change==='done')await changeTask(f.action.id,{status:'done'});
   if(change==='email')await sql`update auth_user set email=${'changed-'+randomUUID()+'@example.invalid'} where id=${f.owner.id}`;
   if(change==='inactive')await sql`update cms_memberships set active=false where user_id=${f.owner.id}`;
   if(change==='banned')await sql`update auth_user set banned=true where id=${f.owner.id}`;
   if(change==='rights')await sql`update cms_memberships set role_id='sponsor' where user_id=${f.owner.id}`;
   if(change==='source')await changeTask(f.action.id,{title:'Gewijzigde sponsorafspraak'});
   await deliverSponsorWeeklyReminder(row.id,new Date(now.getTime()+60000));assert.equal(requests.length,before,change);assert.equal((await intent(f.owner.id,now)).status,'cancelled',change);
   await scheduleSponsorWeeklyReminders(new Date(now.getTime()+86400000));assert.equal((await intent(f.owner.id,now)).id,row.id,'No replacement intent during the same week');await changeTask(f.action.id,{status:'done'});
  }
 });
 await t.test('ineligible accounts and unassigned tasks receive no actions; unsigned agreements become pending proposals',async()=>{
  const fixtures=await Promise.all(Array.from({length:7},()=>fixture()));
  await sql`update cms_memberships set active=false where user_id=${fixtures[0].owner.id}`;
  await sql`update auth_user set banned=true where id=${fixtures[1].owner.id}`;
  await sql`update cms_memberships set role_id='sponsor' where user_id=${fixtures[2].owner.id}`;
  const role='weekly-team-'+randomUUID();await sql`insert into cms_roles(id,name,team_scoped) values (${role},'Fictieve teamrol',true)`;await sql`insert into cms_grants(role_id,module,action) values (${role},'sponsors','read')`;await sql`update cms_memberships set role_id=${role} where user_id=${fixtures[3].owner.id}`;
  await sql`update auth_user set email=${'invalid-'+randomUUID()} where id=${fixtures[4].owner.id}`;
  await sql`update cms_sponsor_records set data=jsonb_set(data,'{status}','"awaiting-club-signature"'::jsonb) where id=${fixtures[5].agreement.id}`;
  await changeTask(fixtures[6].action.id,{ownerId:''});
  const now=atNoon();await scheduleSponsorWeeklyReminders(now);for(const [index,f] of fixtures.entries()){
   const row=await intent(f.owner.id,now);
   if(index===5){assert.ok(row);assert.deepEqual(row.actions,[]);assert.deepEqual(row.pending_proposals.map((value:any)=>value.referenceId),[f.agreement.id]);}
   else assert.equal(row,undefined);
   await changeTask(f.action.id,{status:'done'});
  }
 });
 await t.test('a failed attempt is not retried at 23 hours, nor backfilled into a later week',async()=>{
  const f=await fixture(),now=atNoon();await scheduleSponsorWeeklyReminders(now);const row=await intent(f.owner.id,now);reject=true;await assert.rejects(deliverSponsorWeeklyReminder(row.id,now));reject=false;
  const before=requests.length;await deliverSponsorWeeklyReminder(row.id,new Date(now.getTime()+23*3600000));assert.equal(requests.length,before);assert.equal((await intent(f.owner.id,now)).status,'cancelled');
  const second=await fixture(),following=atNoon();await scheduleSponsorWeeklyReminders(following);const old=await intent(second.owner.id,following);assert.ok(old);await deliverSponsorWeeklyReminder(old.id,new Date(following.getTime()+7*86400000));assert.equal(requests.length,before);assert.equal((await intent(second.owner.id,following)).status,'cancelled');
  await changeTask(f.action.id,{status:'done'});await changeTask(second.action.id,{status:'done'});
 });
 await t.test('one personal digest separates paid actions, waiting signatures and waiting invoices',async()=>{
  const paid=await fixture(),proposal=await fixture(paid.owner),unpaid=await fixture(paid.owner),other=await fixture();
  await sql`update cms_sponsor_records set data=jsonb_set(data,'{status}','"awaiting-club-signature"'::jsonb) where id=${proposal.agreement.id}`;
  await sql`update cms_sponsor_records set data=jsonb_set(data,'{status}','"open"'::jsonb) where id=${unpaid.invoice.id}`;
  const now=atNoon();await scheduleSponsorWeeklyReminders(now);const row=await intent(paid.owner.id,now);assert.ok(row);
  assert.deepEqual(row.actions.map((value:any)=>value.taskId),[paid.action.id]);
  assert.deepEqual(row.pending_proposals.map((value:any)=>value.referenceId),[proposal.agreement.id]);
  assert.deepEqual(row.pending_payments.map((value:any)=>value.referenceId),[unpaid.invoice.id]);
  const before=requests.length;await deliverSponsorWeeklyReminder(row.id,now);assert.equal(requests.length,before+1);
  const mail=JSON.parse(requests.at(-1)!.body);
  assert.ok(mail.text.indexOf('Te doen')<mail.text.indexOf('Afwachtende conceptvoorstellen'));
  assert.ok(mail.text.indexOf('Afwachtende conceptvoorstellen')<mail.text.indexOf('Afwachtende betalingen'));
  assert.match(mail.html,/<table/);assert.ok(!mail.text.includes(other.company.name));
  const frozen=JSON.parse((await intent(paid.owner.id,now)).snapshot_bytes);assert.equal(frozen.version,2);
  assert.equal(frozen.pendingProposals.length,1);assert.equal(frozen.pendingPayments.length,1);
  for(const f of [paid,proposal,unpaid,other])await changeTask(f.action.id,{status:'done'});
 });
 await t.test('payment-only digests freeze both tables and cancel a stale retry after settlement',async()=>{
  const f=await fixture();await sql`update cms_sponsor_records set data=jsonb_set(data,'{status}','"open"'::jsonb) where id=${f.invoice.id}`;
  const now=atNoon();await scheduleSponsorWeeklyReminders(now);const row=await intent(f.owner.id,now);assert.ok(row);assert.deepEqual(row.actions,[]);assert.equal(row.pending_payments.length,1);
  assert.equal(await note(f.owner.id,now),null,'No unpaid execution task appears in the personal action note');
  reject=true;await assert.rejects(deliverSponsorWeeklyReminder(row.id,now));reject=false;
  const frozen=await intent(f.owner.id,now),mail=JSON.parse(requests.at(-1)!.body);
  assert.match(mail.text,/Afwachtende betalingen/);assert.ok(!mail.text.includes('• '+f.company.name));
  await assert.rejects(sql`update cms_sponsor_weekly_reminders set pending_payments='[]'::jsonb where id=${row.id}`);
  await assert.rejects(sql`update cms_sponsor_weekly_reminders set pending_proposals='[{"referenceId":"tamper"}]'::jsonb where id=${row.id}`);
  const before=requests.length;await sql`update cms_sponsor_records set data=jsonb_set(data,'{status}','"paid"'::jsonb) where id=${f.invoice.id}`;
  await deliverSponsorWeeklyReminder(row.id,new Date(now.getTime()+60000));assert.equal(requests.length,before);
  const after=await intent(f.owner.id,now);assert.equal(after.status,'cancelled');assert.equal(after.snapshot_bytes,frozen.snapshot_bytes);
  await changeTask(f.action.id,{status:'done'});
 });
 await t.test('signature-only digest is queued and sent without inventing an execution action',async()=>{
  const f=await fixture();await sql`update cms_sponsor_records set data=jsonb_set(data,'{status}','"awaiting-signature"'::jsonb) where id=${f.agreement.id}`;
  const now=atNoon();await scheduleSponsorWeeklyReminders(now);const row=await intent(f.owner.id,now);assert.ok(row);assert.deepEqual(row.actions,[]);assert.equal(row.pending_proposals.length,1);
  const before=requests.length;await deliverSponsorWeeklyReminder(row.id,now);assert.equal(requests.length,before+1);
  assert.equal((await intent(f.owner.id,now)).status,'accepted');assert.match(JSON.parse(requests.at(-1)!.body).text,/Afwachtende conceptvoorstellen/);
  await changeTask(f.action.id,{status:'done'});
 });
 await t.test('expired final claims are reconciled without resending; fresh leases and other job kinds stay untouched',async()=>{
  const f=await fixture(),live=await fixture(),now=atNoon();await scheduleSponsorWeeklyReminders(now);const row=await intent(f.owner.id,now),active=await intent(live.owner.id,now);assert.ok(row);assert.ok(active);
  await sql`update cms_jobs set status='processing',attempts=max_attempts,lease_owner='crashed-worker',lease_until=now()-interval '2 minutes' where operation_id=${'sponsor-weekly-'+row.id}`;
  await sql`update cms_jobs set status='processing',attempts=max_attempts,lease_owner='live-worker',lease_until=now()+interval '2 minutes' where operation_id=${'sponsor-weekly-'+active.id}`;
  const other=randomUUID();otherJobs.push(other);await sql`insert into cms_jobs(id,operation_id,kind,payload,status,attempts,max_attempts,lease_until) values (${other},${'weekly-other-'+other},'unrelated-job',${sql.json({deliveryId:row.id})},'processing',6,6,now()-interval '2 minutes')`;
  const before=requests.length;await scheduleSponsorWeeklyReminders(now);assert.equal(requests.length,before);assert.equal((await intent(f.owner.id,now)).status,'failed');assert.equal((await sql`select status from cms_jobs where operation_id=${'sponsor-weekly-'+row.id}`)[0].status,'failed');assert.equal((await intent(live.owner.id,now)).status,'queued');assert.equal((await sql`select status from cms_jobs where operation_id=${'sponsor-weekly-'+active.id}`)[0].status,'processing');assert.equal((await sql`select status from cms_jobs where id=${other}`)[0].status,'processing');
  await changeTask(f.action.id,{status:'done'});await changeTask(live.action.id,{status:'done'});
 });
 await t.test('new intent tables are private, frozen messages immutable, and activation/runs append-only',async()=>{
  const f=await fixture(),now=atNoon();await scheduleSponsorWeeklyReminders(now);const row=await intent(f.owner.id,now);reject=true;await assert.rejects(deliverSponsorWeeklyReminder(row.id,now));reject=false;
  for(const table of ['cms_sponsor_weekly_reminders','cms_sponsor_weekly_reminder_schedule','cms_sponsor_weekly_reminder_runs']){
   const [security]=await inspection`select relrowsecurity from pg_class where oid=${'public.'+table}::regclass`;assert.equal(security.relrowsecurity,true);
   for(const role of ['anon','authenticated','service_role']){
    const [privileges]=await inspection`select has_table_privilege(${role},${'public.'+table},'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') as allowed`;assert.equal(privileges.allowed,false,role+' '+table);
    await assert.rejects(inspection.begin(async tx=>{await tx.unsafe('set local role '+role);await tx.unsafe('select * from '+table);}));
   }
   const [privileges]=await inspection`select has_table_privilege('duindorp_app',${'public.'+table},'DELETE,TRUNCATE') as allowed`;assert.equal(privileges.allowed,false);
  }
  await assert.rejects(sql`update cms_sponsor_weekly_reminders set snapshot_bytes='{}' where id=${row.id}`);
  await assert.rejects(sql`update cms_sponsor_weekly_reminders set snapshot_hash=null where id=${row.id}`);
  await assert.rejects(sql`update cms_sponsor_weekly_reminders set first_attempt_at=first_attempt_at+interval '1 second' where id=${row.id}`);
  await assert.rejects(sql`update cms_sponsor_weekly_reminders set actions='[]'::jsonb where id=${row.id}`);
  await assert.rejects(sql`delete from cms_sponsor_weekly_reminders where id=${row.id}`);
  await assert.rejects(sql`update cms_sponsor_weekly_reminder_schedule set activated_at=now()`);
  await assert.rejects(sql`delete from cms_sponsor_weekly_reminder_runs where week_start=${sponsorWeeklyWindow(now)!.weekStart}::date`);
  await assert.rejects(sql`update cms_sponsor_weekly_reminder_runs set scanned_at=now() where week_start=${sponsorWeeklyWindow(now)!.weekStart}::date`);
  const noHash=randomUUID(),noHashWeek=sponsorWeeklyWindow(atNoon())!.weekStart;await assert.rejects(sql`insert into cms_sponsor_weekly_reminders(id,user_id,week_start,actions,first_attempt_at,snapshot_bytes,snapshot_hash) values (${noHash},${f.owner.id},${noHashWeek}::date,${sql.json(row.actions)},now(),'{}',null)`,(error:any)=>error.constraint_name==='sponsor_weekly_snapshot_check');
  await changeTask(f.action.id,{status:'done'});
 });
});
