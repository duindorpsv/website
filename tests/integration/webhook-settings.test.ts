import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import postgres from 'postgres';
import {Webhook} from 'svix';
import {closeDb} from '../../db';
import {databaseOptions} from '../../lib/server/database-config';
import {getAuth} from '../../lib/server/auth';
import {createMollieSettings} from '../../lib/cms/mollie';
import {resendEventTypes} from '../../lib/cms/resend-status';
import {assertLocalSupabaseTests,loginEmail,authCookies} from '../helpers/supabase-auth';
import {GET,POST} from '../../app/api/cms/webhooks/route';
import {POST as resendCallback} from '../../app/api/webhooks/resend/route';
import {GET as cmsRead} from '../../app/api/cms/[...path]/route';
import {actorPrincipal} from '../../lib/server/permissions';
import {newsletterWorkspace,mutateNewsletter} from '../../lib/server/newsletter-workspace';

assertLocalSupabaseTests();
const sql=postgres(process.env.MIGRATION_DATABASE_URL||process.env.DATABASE_URL!,databaseOptions(1)),base=process.env.APP_BASE_URL!,origin=new URL(base).origin;
after(async()=>{await closeDb();await sql.end();});
function request(cookie:string,body?:unknown,requestOrigin=origin){return new Request(base+'/api/cms/webhooks',{method:body?'POST':'GET',headers:{cookie,origin:requestOrigin,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});}
async function read(cookie:string){const response=await GET(request(cookie));return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json()};}
async function command(cookie:string,body:unknown,requestOrigin=origin){const response=await POST(request(cookie,body,requestOrigin));return {status:response.status,cache:response.headers.get('cache-control'),body:await response.json()};}
async function actor(grants:{module:string;action:string}[],teamScoped=false,existingRole?:'admin'){
 const role=existingRole||'webhook-settings-'+randomUUID();
 if(!existingRole){await sql`insert into cms_roles(id,name,description,team_scoped) values (${role},'Fictieve webhookrol','Geïsoleerde instellingencontrole',${teamScoped})`;
 for(const grant of grants)await sql`insert into cms_grants(role_id,module,action) values (${role},${grant.module},${grant.action})`;}
 const {user}=await getAuth().api.createUser({body:{email:'webhook-settings-'+randomUUID()+'@example.invalid',name:'Fictieve webhookbeheerder',password:randomUUID()+randomUUID()}});
 await sql`insert into cms_memberships(user_id,role_id) values (${user.id},${role})`;
 return {...user,role,cookie:authCookies(await loginEmail(user.email))};
}
const secret=()=> 'whsec_'+randomBytes(32).toString('base64');

test('central webhooks: actual administrator role, private safe projection, versioned secret and signed callback',{timeout:120000},async t=>{
 const manager=await actor([],false,'admin'),otherManager=await actor([{module:'settings',action:'read'},{module:'settings',action:'update'},{module:'settings',action:'manage'},{module:'news',action:'*'}]),sponsor=await actor([{module:'sponsors',action:'*'}]),team=await actor([{module:'settings',action:'*'}],true);
 const savedProvider=await sql`select * from cms_newsletter_resources where id='newsletter-provider'`,savedMollie=await sql`select * from cms_records where id='site-mollie'`,environmentSecret=process.env.RESEND_WEBHOOK_SECRET,originalFetch=globalThis.fetch;
 const oldSecret=secret(),newSecret=secret(),changedSecret=secret(),existingData={webhookSecret:oldSecret,webhookId:'wh_existing_fixture',unrelated:{preserve:'shared-newsletter-configuration'}};
 let providerCalls=0;
 t.after(async()=>{
  globalThis.fetch=originalFetch;if(environmentSecret===undefined)delete process.env.RESEND_WEBHOOK_SECRET;else process.env.RESEND_WEBHOOK_SECRET=environmentSecret;
  await sql`delete from cms_newsletter_resources where id='newsletter-provider'`;if(savedProvider[0])await sql`insert into cms_newsletter_resources ${sql(savedProvider[0])}`;
  await sql`delete from cms_records where id='site-mollie'`;if(savedMollie[0])await sql`insert into cms_records ${sql(savedMollie[0])}`;
 });
 delete process.env.RESEND_WEBHOOK_SECRET;
 await sql`delete from cms_newsletter_resources where id='newsletter-provider'`;
 const mollie=createMollieSettings();mollie.mode='live';await sql`insert into cms_records(id,module,title,draft) values ('site-mollie','mollieSettings','Fictieve webhookomgeving',${sql.json(mollie as any)}) on conflict(id) do update set draft=excluded.draft`;
 globalThis.fetch=async(input,init)=>{const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);if(['api.resend.com','api.mollie.com'].includes(url.hostname)){providerCalls++;throw Error('Saving a webhook secret must not contact a payment or mail provider');}return originalFetch(input,init);};

 await t.test('only the actual administrator role can manage technical webhooks; settings, sponsor and team grants cannot',async()=>{
  const value=await read(manager.cookie);assert.equal(value.status,200);assert.equal(value.cache,'private, no-store');assert.equal(value.body.resend.configured,false);assert.equal(value.body.resend.source,'none');assert.equal(value.body.resend.version,0);
  assert.equal(value.body.resend.url,new URL('/api/webhooks/resend',base).href);assert.deepEqual(value.body.resend.events,[...resendEventTypes]);assert.equal(value.body.mollie.url,new URL('/api/sponsorship/payments/webhook',base).href);assert.equal(value.body.mollie.registration,'per-payment');assert.equal(value.body.mollie.configured,true);assert.equal(value.body.mollie.mode,'live');
  assert.equal((await read('')).status,401);
  const body={operationId:randomUUID(),action:'resend-secret',expectedVersion:0,secret:newSecret};
  for(const user of [otherManager,sponsor,team]){assert.equal((await read(user.cookie)).status,403);assert.equal((await command(user.cookie,body)).status,403);}
  assert.equal((await command(manager.cookie,body,'https://foreign.example.invalid')).status,403);assert.equal((await command(manager.cookie,body,'')).status,403);
  assert.equal((await sql`select id from cms_newsletter_resources where id='newsletter-provider'`).length,0);
 });

 await t.test('a settings/news manager keeps newsletter management but receives neutral provider DTOs and cannot configure mail webhooks',async()=>{
  const ordinary=await actorPrincipal(otherManager.id),admin=await actorPrincipal(manager.id),workspace=await newsletterWorkspace(ordinary),adminWorkspace=await newsletterWorkspace(admin);
  assert.equal(workspace.permissions.manage,true);assert.equal(workspace.permissions.providerAdmin,false);assert.equal(workspace.provider.name,'E-mail');assert.equal(adminWorkspace.permissions.providerAdmin,true);assert.equal(adminWorkspace.provider.name,'Resend');
  for(const action of ['connect','webhook'])await assert.rejects(mutateNewsletter(ordinary,{operationId:randomUUID(),action,...(action==='webhook'?{data:{secret:newSecret}}:{})}),(error:any)=>error.status===403&&!/resend/i.test(error.message));
  const integrations=async(cookie:string)=>{const response=await cmsRead(new Request(base+'/api/cms/integrations',{headers:{cookie}}),{params:Promise.resolve({path:['integrations']})});assert.equal(response.status,200);return response.json();};
  assert.equal((await integrations(otherManager.cookie)).mailProvider,'email');assert.equal((await integrations(manager.cookie)).mailProvider,'resend');
  assert.equal(providerCalls,0);assert.equal((await sql`select id from cms_newsletter_resources where id='newsletter-provider'`).length,0);
 });

 await t.test('environment secret is reported safely without being copied into a response or private provider record',async()=>{
  process.env.RESEND_WEBHOOK_SECRET=oldSecret;
  try{const value=await read(manager.cookie);assert.equal(value.status,200);assert.equal(value.body.resend.configured,true);assert.equal(value.body.resend.source,'environment');assert.equal(value.body.resend.version,0);assert.ok(!JSON.stringify(value.body).includes(oldSecret));assert.equal((await sql`select id from cms_newsletter_resources where id='newsletter-provider'`).length,0);}finally{delete process.env.RESEND_WEBHOOK_SECRET;}
 });

 const operationId=randomUUID(),input={operationId,action:'resend-secret',expectedVersion:7,secret:newSecret};
 let accepted:any;
 await t.test('manual secret update preserves shared provider data and never exposes the secret in response, audit or operation cache',async()=>{
  await sql`insert into cms_newsletter_resources(id,kind,data,version) values ('newsletter-provider','provider',${sql.json(existingData)},7)`;
  accepted=await command(manager.cookie,input);assert.equal(accepted.status,200,accepted.body.message);assert.equal(accepted.cache,'private, no-store');assert.equal(accepted.body.resend.version,8);assert.equal(accepted.body.resend.source,'backoffice');assert.equal(accepted.body.resend.configured,true);
  const [stored]=await sql`select data,version from cms_newsletter_resources where id='newsletter-provider'`;assert.equal(stored.version,8);assert.deepEqual(stored.data,{...existingData,webhookSecret:newSecret});
  const operation=await sql`select response from cms_operations where id=${operationId}`,audit=await sql`select action,metadata from cms_audit where actor_id=${manager.id}`;assert.equal(operation.length,1);
  for(const value of [accepted.body,operation,audit])for(const token of [oldSecret,newSecret])assert.ok(!JSON.stringify(value).includes(token),'Secrets never enter public DTOs or logs/operation cache');
  const ordinaryAuditResponse=await cmsRead(new Request(base+'/api/cms/audit?limit=100',{headers:{cookie:otherManager.cookie}}),{params:Promise.resolve({path:['audit']})});assert.equal(ordinaryAuditResponse.status,200);
  const ordinaryAudit=await ordinaryAuditResponse.json(),providerEntry=ordinaryAudit.items.find((row:any)=>row.request_id===operationId);assert.ok(providerEntry);assert.doesNotMatch(providerEntry.action,/resend/i);assert.match(providerEntry.action,/e-mail/i);
  const repeated=await command(manager.cookie,input);assert.equal(repeated.status,200);assert.deepEqual(repeated.body,accepted.body);assert.equal((await sql`select version from cms_newsletter_resources where id='newsletter-provider'`)[0].version,8);
 });

 await t.test('operation replay binds actor and exact payload; stale versions and malformed secrets do not overwrite configuration',async()=>{
  assert.equal((await command(manager.cookie,{...input,secret:changedSecret})).status,409);assert.equal((await command(otherManager.cookie,input)).status,403);
  assert.equal((await command(manager.cookie,{...input,operationId:randomUUID(),secret:changedSecret})).status,409);
  for(const value of [{...input,operationId:randomUUID(),expectedVersion:8,secret:'whsec_too-short'},{...input,operationId:randomUUID(),expectedVersion:8,secret:newSecret,webhookUrl:'https://foreign.example.invalid/callback'},{...input,operationId:randomUUID(),expectedVersion:8,secret:'whsec_'+('A'.repeat(501))},{...input,operationId:randomUUID(),expectedVersion:8,secret:'whsec_'+('A'.repeat(20))+'=AAAA'}])assert.equal((await command(manager.cookie,value)).status,422);
  const [stored]=await sql`select data,version from cms_newsletter_resources where id='newsletter-provider'`;assert.equal(stored.version,8);assert.equal(stored.data.webhookSecret,newSecret);
 });

 await t.test('configured secret verifies a real signed callback and only safe last-received evidence appears in settings',async()=>{
  const id='msg_settings_'+randomUUID(),now=new Date(),raw=JSON.stringify({type:'email.delivered',created_at:now.toISOString(),data:{email_id:randomUUID(),to:['private-fixture@example.invalid'],subject:'Private webhook fixture'}}),hook=new Webhook(newSecret);
  const headers={'svix-id':id,'svix-timestamp':String(Math.floor(now.getTime()/1000)),'svix-signature':hook.sign(id,now,raw),'Content-Type':'application/json'};
  const invalid=await resendCallback(new Request(base+'/api/webhooks/resend',{method:'POST',headers:{...headers,'svix-signature':new Webhook(oldSecret).sign(id,now,raw)},body:raw}));assert.equal(invalid.status,400);
  const received=await resendCallback(new Request(base+'/api/webhooks/resend',{method:'POST',headers,body:raw}));assert.equal(received.status,200);
  const value=await read(manager.cookie);assert.equal(value.status,200);assert.ok(Number.isFinite(Date.parse(value.body.resend.lastReceivedAt)));assert.ok(Date.parse(value.body.resend.lastReceivedAt)>=now.getTime()-1000);
  for(const token of [newSecret,'private-fixture@example.invalid','Private webhook fixture'])assert.ok(!JSON.stringify(value.body).includes(token));
 });

 await t.test('permission changes invalidate existing-session reads and writes immediately',async()=>{
  await sql`update cms_memberships set role_id=${otherManager.role} where user_id=${manager.id}`;
  assert.equal((await read(manager.cookie)).status,403);assert.equal((await command(manager.cookie,{operationId:randomUUID(),action:'resend-secret',expectedVersion:8,secret:changedSecret})).status,403);
  assert.equal((await sql`select data->>'webhookSecret' as secret from cms_newsletter_resources where id='newsletter-provider'`)[0].secret,newSecret);assert.equal(providerCalls,0);
 });
});
