import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {after,test} from 'node:test';
import postgres from 'postgres';
import {Webhook} from 'svix';
import {sqlClient,closeDb} from '../../db';
import {databaseOptions} from '../../lib/server/database-config';
import {readResendStatuses,resendOperation} from '../../lib/server/resend-status';
import {POST} from '../../app/api/webhooks/resend/route';
import {assertLocalSupabaseTests} from '../helpers/supabase-auth';
assertLocalSupabaseTests();
const migrationUrl=process.env.MIGRATION_DATABASE_URL||process.env.DATABASE_URL!;
assert.ok(['127.0.0.1','localhost'].includes(new URL(migrationUrl).hostname));
const sql=sqlClient(),inspection=postgres(migrationUrl,databaseOptions(1));
after(async()=>{await inspection.end();await closeDb();});

test('shared Resend endpoint authenticates, deduplicates and reconciles early events without retaining payloads',async t=>{
 const [previous]=await sql`select * from cms_newsletter_resources where id='newsletter-provider'`,previousEnv=process.env.RESEND_WEBHOOK_SECRET;
 const secret='whsec_'+randomBytes(32).toString('base64'),fallback='whsec_'+randomBytes(32).toString('base64'),webhook=new Webhook(secret),ids:string[]=[];
 t.after(async()=>{
  if(ids.length)await inspection`delete from cms_resend_events where id in ${inspection(ids)}`;
  await sql`delete from cms_newsletter_resources where id='newsletter-provider'`;if(previous)await sql`insert into cms_newsletter_resources ${sql(previous)}`;
  if(previousEnv===undefined)delete process.env.RESEND_WEBHOOK_SECRET;else process.env.RESEND_WEBHOOK_SECRET=previousEnv;
 });
 process.env.RESEND_WEBHOOK_SECRET=fallback;
 await sql`insert into cms_newsletter_resources(id,kind,data) values ('newsletter-provider','provider',${sql.json({webhookSecret:secret})}) on conflict(id) do update set data=excluded.data`;
 function signed(type:string,providerId:string,operation?:string,occurredAt=new Date(),signer=webhook){
  const id='msg_'+randomUUID(),now=new Date(),raw=JSON.stringify({type,created_at:occurredAt.toISOString(),data:{email_id:providerId,tags:operation?{cms_operation:operation}:{},to:['private-recipient@example.invalid'],subject:'Private frozen sponsor message',click:{link:'https://example.invalid/personal-signing-token',ipAddress:'192.0.2.1'}}});ids.push(id);
  return {id,raw,headers:new Headers({'svix-id':id,'svix-timestamp':String(Math.floor(now.getTime()/1000)),'svix-signature':signer.sign(id,now,raw)})};
 }
 async function receive(value:ReturnType<typeof signed>){return POST(new Request(new URL('/api/webhooks/resend',process.env.APP_BASE_URL!),{method:'POST',headers:value.headers,body:value.raw}));}
 const providerId=randomUUID(),messageId='invoice-mail-'+randomUUID(),operation=resendOperation(messageId),early=signed('email.delivered',providerId,operation);
 assert.equal((await receive({...early,headers:new Headers()})).status,400);
 assert.equal((await receive(signed('email.delivered',providerId,operation,new Date(),new Webhook(fallback)))).status,400,'A stored backoffice signing secret takes precedence over the environment fallback');
 assert.equal((await sql`select id from cms_resend_events where provider_id=${providerId}::uuid`).length,0);
 assert.equal((await receive(early)).status,200);
 const [persisted]=await sql`select * from cms_resend_events where id=${early.id}`;assert.equal(persisted.operation_hash,operation);
 assert.ok(!JSON.stringify(persisted).includes('private-recipient'));assert.ok(!JSON.stringify(persisted).includes('personal-signing-token'));assert.ok(!JSON.stringify(persisted).includes('Private frozen sponsor message'));assert.ok(!JSON.stringify(persisted).includes('192.0.2.1'));
 assert.equal((await receive(early)).status,200);
 assert.deepEqual((await sql`select * from cms_resend_events where id=${early.id}`)[0],persisted);
 assert.equal((await sql`select count(*)::int as n from cms_resend_events where id=${early.id}`)[0].n,1);
 assert.equal((await readResendStatuses(sql,[{key:'before-sender-commit',messageId}])).get('before-sender-commit')?.status,'delivered');
 assert.equal((await readResendStatuses(sql,[{key:'receipt-without-operation',providerId}])).get('receipt-without-operation')?.status,'delivered');
 assert.equal((await readResendStatuses(sql,[{key:'unauthorized-or-unrelated',messageId:messageId+'-other'}])).size,0);
 const secondRecipient=signed('email.bounced',randomUUID(),operation);assert.equal((await receive(secondRecipient)).status,200);assert.equal((await readResendStatuses(sql,[{key:'actual-receipt',messageId,providerId}])).get('actual-receipt')?.status,'delivered','A batch peer sharing the operation tag cannot replace this recipient provider receipt');
 const clicked=signed('email.clicked',providerId,operation,new Date(Date.now()+3000)),bounce=signed('email.bounced',providerId,operation,new Date(Date.now()-1000));
 assert.equal((await receive(clicked)).status,200);assert.equal((await receive(bounce)).status,200);
 const status=(await readResendStatuses(sql,[{key:'mail',messageId,providerId}])).get('mail')!;assert.equal(status.status,'bounced');assert.ok(status.clickedAt);assert.ok(status.deliveredAt);assert.equal(status.problemAt,JSON.parse(bounce.raw).created_at);
 const missingTag=signed('email.opened',randomUUID());assert.equal((await receive(missingTag)).status,200);
 const missingProvider=JSON.parse(missingTag.raw).data.email_id;assert.equal((await readResendStatuses(sql,[{key:'late-receipt',providerId:missingProvider}])).get('late-receipt')?.status,'opened');
 const ignored=signed('domain.created',randomUUID());assert.equal((await receive(ignored)).status,200);assert.equal((await sql`select id from cms_resend_events where id=${ignored.id}`).length,0);
 const large=new Request(new URL('/api/webhooks/resend',process.env.APP_BASE_URL!),{method:'POST',body:'x'.repeat(100001)});assert.equal((await POST(large)).status,413);
 const [security]=await inspection`select c.relrowsecurity,has_table_privilege('anon','public.cms_resend_events','select') as anon_read,has_table_privilege('authenticated','public.cms_resend_events','select') as authenticated_read,has_table_privilege('anon','public.cms_resend_events','insert') as anon_write from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='cms_resend_events'`;
 assert.deepEqual(security,{relrowsecurity:true,anon_read:false,authenticated_read:false,anon_write:false});
});
