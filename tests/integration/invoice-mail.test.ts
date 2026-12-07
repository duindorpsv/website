import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createHash,randomUUID,randomBytes} from 'node:crypto';
import postgres from 'postgres';
import {databaseOptions} from '../../lib/server/database-config';
import {sqlClient,closeDb} from '../../db';
import {getAuth,deliverEmailCode} from '../../lib/server/auth';
import {archiveDonorInvoice,donorInvoiceDownload} from '../../lib/server/donor-invoices';
import {buildDonorInvoicePdf} from '../../lib/server/donor-invoice-pdf';
import {getObject} from '../../lib/server/storage';
import {requestInvoiceMail,deliverInvoiceMail,invoicePaymentUrl,enrichInvoiceMailStatuses,type InvoiceMailRuntime} from '../../lib/server/invoice-mail';
import {createInvoicePayment} from '../../lib/server/mollie-payments';
import {workspaceCommands} from '../../lib/server/sponsor-commands';
import {workspaceRead} from '../../lib/server/sponsor-workspace';
import {sponsorInvoiceDownload} from '../../lib/server/sponsor-files';
import {processMollieWebhook,readInvoicePayment} from '../../lib/server/mollie-payments';
import {resendWebhookFixture} from '../helpers/resend-webhook';
import {resolveMollieCredential} from '../../lib/server/mollie-provider';
import {calculateSponsorTotals} from '../../lib/cms/sponsorship';
import {createMollieSettings as newMollieSettings} from '../../lib/cms/mollie';
import {donorInvoiceSchema} from '../../lib/cms/sponsorship-schema';
import {workspaceLocks} from '../../lib/server/sponsor-access';
import {GET,POST} from '../../app/api/sponsorship/invoice-mail/route';
import {GET as paymentEntryGet,POST as paymentEntryPost} from '../../app/api/sponsorship/invoice-payment/route';
import {assertLocalSupabaseTests,authCookies,authPost} from '../helpers/supabase-auth';
import {capturedEmailCode} from '../helpers/email-code';
import {sponsorPdfFixture} from '../helpers/sponsor-pdf-fixture';
import type {DonorInvoice,SponsorInvoice} from '../../lib/cms/sponsorship-types';

assertLocalSupabaseTests();
const migrationUrl=process.env.MIGRATION_DATABASE_URL||process.env.DATABASE_URL!;assert.ok(['127.0.0.1','localhost'].includes(new URL(migrationUrl).hostname));
const sql=sqlClient(),inspection=postgres(migrationUrl,databaseOptions(1));after(async()=>{await inspection.end();await closeDb();});
const base=process.env.APP_BASE_URL!,digest=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
type Source={sourceKind:'donors'|'sponsors';sourceId:string;number:string;amountCents:number};
function request(cookie:string,value?:unknown,origin=new URL(base).origin,query=''){
 return new Request(new URL('/api/sponsorship/invoice-mail'+query,base),{method:value?'POST':'GET',headers:{cookie,origin,'Content-Type':'application/json'},...(value?{body:JSON.stringify(value)}:{})});
}
async function actor(role:string){
 const email='invoice-mail-'+randomUUID()+'@example.invalid',{user}=await getAuth().api.createUser({body:{email,name:'Fictieve factuurbeheerder',password:randomUUID()+randomUUID()}});
 await sql`insert into cms_memberships(user_id,role_id) values (${user.id},${role})`;
 const since=Date.now(),response=await authPost('email-code/request',{email}),cookie=authCookies(response),nonce=/duindorp-login=([a-f0-9]{64})/.exec(cookie)?.[1];assert.ok(nonce);
 const operation='login-'+digest(nonce),[job]=await sql`select id,payload from cms_jobs where operation_id=${operation}`;assert.ok(job);
 await deliverEmailCode(job.payload,'<'+operation+'@duindorp.invalid>');await sql`update cms_jobs set status='done' where id=${job.id}`;
 const signed=await authPost('email-code/verify',{email,code:await capturedEmailCode(email,since)},cookie);assert.equal(signed.status,200);
 return {...user,cookie:authCookies(signed)};
}

test('invoice mail freezes the Mollie request and PDF, retries safely and permits intentional resends',{timeout:120000},async t=>{
 const webhookEvent=await resendWebhookFixture(t,sql);
 const originalFetch=globalThis.fetch,secrets=['MOLLIE_LIVE_TOKEN','MOLLIE_LIVE_BINDING'] as const,previous=Object.fromEntries(secrets.map(key=>[key,process.env[key]])),[oldConfig]=await sql`select * from cms_records where id='site-mollie'`;
 const sources:Source[]=[],deliveries:string[]=[],createdBodies=new Map<string,string>(),provider=new Map<string,{body:any;status:string}>(),mail:{body:string;key:string}[]=[];
 let rejectMail=false,createCalls=0,providerGets=0;
 t.after(async()=>{
  globalThis.fetch=originalFetch;
  if(deliveries.length)await sql`update cms_jobs set status='cancelled',lease_owner=null,lease_until=null where kind='invoice-mail' and payload->>'deliveryId' in ${sql(deliveries)}`;
  if(sources.length)await sql`update cms_jobs set status='cancelled',lease_owner=null,lease_until=null where kind='mollie-payment-verify' and payload->>'providerId' in (select provider_id from cms_mollie_payment_attempts where source_id in ${sql(sources.map(row=>row.sourceId))})`;
  await sql`delete from cms_records where id='site-mollie'`;if(oldConfig)await sql`insert into cms_records ${sql(oldConfig)}`;
  for(const key of secrets){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}
 });
 process.env.MOLLIE_LIVE_TOKEN='live_synthetic_invoice_mail_never_sent';
 process.env.MOLLIE_LIVE_BINDING=JSON.stringify({clubId:'duindorpsv',organizationId:'org_invoicefixture',mode:'live',authMode:'advanced-token',credentialKind:'oauth',currentProfileId:'',scopes:['organizations.read','profiles.read','balances.read','payments.read','payments.write','refunds.read'],testmodeParameter:true});
 const settings=newMollieSettings();settings.mode='live';settings.environments.live.paymentsEnabled=true;
 async function saveConfiguration(){await sql`insert into cms_records(id,module,title,draft) values ('site-mollie','mollieSettings','Fictieve factuurmailbetalingen',${sql.json(settings as any)}) on conflict(id) do update set draft=excluded.draft`;}
 await saveConfiguration();
 const admin=await actor('admin'),portal=await actor('sponsor');
 t.beforeEach(async()=>{
  // Independent cases share this synthetic admin and together exceed 20 mail
  // intents in a minute. Isolate only its mail quota; production limits remain.
  const key='invoice-mail:'+admin.id;
  await sql`delete from cms_rate_limits where key=${key}`;
  assert.equal((await sql`select key from cms_rate_limits where key=${key}`).length,0,'Each case starts with only its synthetic admin mail quota reset');
 });
 const credential=resolveMollieCredential('live'),checkedAt=new Date().toISOString();
 settings.environments.live.credentialReference='MOLLIE_LIVE_TOKEN';
 settings.environments.live.catalog={source:'provider',organizationId:credential.binding.organizationId,bindingId:credential.binding.id,fetchedAt:checkedAt,profiles:[{id:'pfl_invoicefixture',name:'Fictief factuurprofiel',website:'https://example.invalid',status:'verified',canReceivePayments:true,mode:'live',readinessCheckedAt:checkedAt}],balances:[{id:'bal_invoicefixture',description:'Fictieve EUR-balans',currency:'EUR',status:'active',mode:'live'}],links:[{profileId:'pfl_invoicefixture',balanceId:'bal_invoicefixture',verifiedBy:'manual',verifiedAt:checkedAt,evidence:'Uitsluitend lokale provideradapter'}]};
 settings.environments.live.streams=settings.environments.live.streams.map(row=>({...row,enabled:row.code!=='webshop',profileId:row.code!=='webshop'?'pfl_invoicefixture':''}));await saveConfiguration();
 const resolved={settings,version:1,configHash:'invoice-mail-local-adapter',credential,route:{mode:'live',available:true,profile:{id:'pfl_invoicefixture'},balance:{id:'bal_invoicefixture'},link:{verifiedBy:'manual',verifiedAt:new Date().toISOString()},stream:{referencePrefix:'FACT'}}};
 const transport:typeof fetch=async(url,init)=>{
  assert.equal(url,'https://api.mollie.com/v2/payments');assert.equal(init?.method,'POST');createCalls++;
  const body=JSON.parse(String(init?.body)),id=body.metadata.attemptId,key=new Headers(init?.headers).get('Idempotency-Key')!;
  if(createdBodies.has(key))assert.equal(createdBodies.get(key),String(init?.body));else createdBodies.set(key,String(init?.body));
  const providerId='tr_'+id.replaceAll('-','');provider.set(providerId,{body,status:'open'});
  return Response.json({id:providerId,_links:{checkout:{href:'https://www.mollie.com/checkout/select-method/'+providerId}}});
 };
 const runtime:Partial<InvoiceMailRuntime>={createPayment:(req,value)=>createInvoicePayment(req,value,{resolveRoute:async()=>resolved as any,readConfiguration:async()=>resolved as any,transport})};
 globalThis.fetch=async(url,init)=>{
  const target=new URL(String(url));
  if(target.origin==='https://api.mollie.com'){
   if(init?.method==='POST')return transport(url,init);
   assert.equal(init?.method,'GET');assert.match(target.pathname,/^\/v2\/payments\/tr_[a-zA-Z0-9]+$/);providerGets++;
   const id=target.pathname.split('/').at(-1)!,row=provider.get(id);assert.ok(row,'Only a known synthetic payment may be fetched');
   return Response.json({id,profileId:'pfl_invoicefixture',mode:'live',amount:row.body.amount,metadata:row.body.metadata,status:row.status,_embedded:{refunds:[],chargebacks:[]}});
  }
  assert.ok(['127.0.0.1','localhost'].includes(target.hostname),'Integration tests never contact external services');
  if(target.origin===new URL(process.env.TEST_MAIL_API_URL!).origin&&init?.method==='POST'){
   const body=String(init.body);mail.push({body,key:new Headers(init.headers).get('Idempotency-Key')!});
   if(rejectMail)return new Response('{}',{status:503});
  }
  return originalFetch(url,init);
 };
 async function donor():Promise<Source&{invoice:DonorInvoice;document:any;archived:Uint8Array}>{
  const id=randomUUID(),now=new Date().toISOString(),lines=[{id:randomUUID(),itemId:'',name:'Fictieve vaste bijdrage',description:'Financiële archiefcontrole',quantity:1,unitPriceCents:1001,taxRate:'0',startDate:'2026-11-27',endDate:''}];
  const invoice=donorInvoiceSchema.parse({id,donorId:randomUUID(),contributionId:randomUUID(),number:'MAIL-'+id,issueDate:'2026-11-27',dueDate:'2026-12-27',status:'open',issuer:{legalName:'Fictieve testclub',address:'Teststraat 1',companyNumber:'',email:'club@example.invalid'},recipient:{id:randomUUID(),name:'Fictieve maildonateur',kind:'person',email:'donor-'+id+'@example.invalid',phone:'',address:'Teststraat 2',postalCode:'1234 AB',city:'Teststad',notes:'',active:true,createdAt:now,updatedAt:now},lines,totals:calculateSponsorTotals(lines as any),totalCents:1001,paidAt:'',paymentMethod:'none',createdAt:now});
  await sql.begin(async tx=>{await workspaceLocks(tx);await tx`insert into cms_sponsor_records(id,kind,data) values (${id},'donorInvoices',${tx.json(invoice)})`;await archiveDonorInvoice(tx,invoice,admin.id,[]);});
  const source={sourceKind:'donors' as const,sourceId:id,number:invoice.number,amountCents:invoice.totalCents};sources.push(source);
  const [document]=await sql`select * from cms_donor_invoice_documents where invoice_id=${id}`;
  return {...source,invoice,document,archived:await getObject(document.storage_key)};
 }
 async function sponsor():Promise<Source>{
  const state=sponsorPdfFixture(),agreement=state.sponsorship!.agreements[0],id=randomUUID(),companyId=randomUUID();
  const company={...state.sponsorship!.sponsors.find(row=>row.id===agreement.sponsorId)!,id:companyId,name:'Fictieve mailpartner '+id};
  agreement.id=randomUUID();agreement.sponsorId=companyId;agreement.number='OV-'+id;agreement.proposalId=randomUUID();
  const lines=[{id:randomUUID(),itemId:'',name:'Fictieve sponsorprestatie',description:'Vastgelegde factuur',quantity:1,unitPriceCents:1001,taxRate:'0' as const}],totals=calculateSponsorTotals(lines);
  const invoice:SponsorInvoice={id,sponsorId:companyId,agreementId:agreement.id,number:'SPMAIL-'+id,issueDate:'2026-11-27',dueDate:'2026-12-27',status:'open',lines,discountCents:0,totals,totalCents:totals.totalCents,paidAt:'',paymentMethod:'none',createdAt:new Date().toISOString()};
  await sql.begin(async tx=>{await workspaceLocks(tx);await tx`insert into cms_sponsor_companies(id,data) values (${companyId},${tx.json(company)})`;await tx`insert into cms_sponsor_records(id,kind,sponsor_id,data,snapshot_bytes) values (${agreement.id},'agreements',${companyId},${tx.json(agreement)},${agreement.snapshotBytes!}),(${id},'invoices',${companyId},${tx.json(invoice)},null)`;await tx`insert into cms_sponsor_documents(agreement_id,sponsor_id,snapshot_bytes,document_hash,document_version) values (${agreement.id},${companyId},${agreement.snapshotBytes!},${agreement.documentHash},${agreement.version})`;});
  const source={sourceKind:'sponsors' as const,sourceId:id,number:invoice.number,amountCents:invoice.totalCents};sources.push(source);return source;
 }
 const input=(source:Source,action:'send'|'retry'='send',deliveryId?:string)=>({sourceKind:source.sourceKind,sourceId:source.sourceId,operationId:randomUUID(),action,...(deliveryId?{deliveryId}:{})});
 async function send(source:Source,body=input(source)){
  const result=await requestInvoiceMail(request(admin.cookie,body),body,runtime);deliveries.push(result.delivery.id);return result;
 }
 function entryRequest(token:string,action=false,origin=new URL(base).origin){return new Request(new URL('/api/sponsorship/invoice-payment',base),{method:action?'POST':'GET',headers:{'X-Invoice-Payment-Link':token,origin,'Content-Type':'application/json'},...(action?{body:JSON.stringify({action:'pay'})}:{})});}
 async function assertArchive(source:Awaited<ReturnType<typeof donor>>){
  const [row]=await sql`select * from cms_donor_invoice_documents where invoice_id=${source.sourceId}`;
  assert.deepEqual(row,source.document);assert.equal(digest(await getObject(row.storage_key)),digest(source.archived));
 }
 const first=await donor();
 await t.test('authorization, CSRF and non-live mode prevent preparation or provider calls',async()=>{
  const body=input(first),before=createCalls;
  assert.equal((await POST(request('',body))).status,401);
  assert.equal((await POST(request(portal.cookie,body))).status,403);
  assert.equal((await POST(request(admin.cookie,body,'https://unrelated.example.invalid'))).status,403);
  await assert.rejects(requestInvoiceMail(request(admin.cookie,body),body,{...runtime,readPayment:async()=>({mode:'test',enabled:true,attempt:null}) as any}),(error:any)=>error.code==='invoice-mail-live');
  settings.environments.live.paymentsEnabled=false;await saveConfiguration();
  await assert.rejects(send(first),(error:any)=>error.code==='invoice-mail-live');
  settings.environments.live.paymentsEnabled=true;await saveConfiguration();
  assert.equal(createCalls,before);assert.equal((await sql`select id from cms_invoice_mail_deliveries where source_id=${first.sourceId}`).length,0);
 });
 await t.test('an uncertain mail retry keeps its ID, body, payment and PDF; explicit resend creates a new intent',async()=>{
  const intent=input(first),created=await send(first,intent),id=created.delivery.id,[row]=await sql`select * from cms_invoice_mail_deliveries where id=${id}`,frozen=JSON.parse(row.snapshot_bytes);
  const [access]=await inspection`select c.relrowsecurity,has_table_privilege('anon','cms_invoice_mail_deliveries','select') as anon,has_table_privilege('authenticated','cms_invoice_mail_deliveries','select') as authenticated,has_table_privilege('service_role','cms_invoice_mail_deliveries','select') as service from pg_class c where c.oid='cms_invoice_mail_deliveries'::regclass`;
  assert.equal(access.relrowsecurity,true);assert.equal(access.anon,false);assert.equal(access.authenticated,false);assert.equal(access.service,false);
  await assert.rejects(inspection.begin(async tx=>{await tx`set local role anon`;await tx`select snapshot_bytes from cms_invoice_mail_deliveries where id=${id}`;}),(error:any)=>error.code==='42501');
  await assert.rejects(inspection`update cms_invoice_mail_deliveries set snapshot_bytes='{}' where id=${id}`,/onveranderlijk/);
  await assert.rejects(inspection`delete from cms_invoice_mail_deliveries where id=${id}`,/bewaard/);
  assert.equal(row.snapshot_hash,digest(row.snapshot_bytes));assert.equal(frozen.pdfHash,digest(Buffer.from(frozen.message.attachments[0].content,'base64')));
  assert.ok(Buffer.from(frozen.message.attachments[0].content,'base64').toString('latin1').includes('/URI ('+frozen.paymentUrl+')'));
  assert.match(frozen.message.html,/Factuur betalen via Mollie/);assert.ok(frozen.message.text.includes(frozen.paymentUrl));assert.equal(frozen.message.to[0],first.invoice.recipient.email);
  assert.equal((await send(first,intent)).delivery.id,id);const before=mail.length;rejectMail=true;
  await assert.rejects(deliverInvoiceMail(id),(error:any)=>error.code==='mail-rejected');rejectMail=false;
  assert.equal((await sql`select status from cms_invoice_mail_deliveries where id=${id}`)[0].status,'failed');
  const retry=await send(first,input(first,'retry',id));assert.equal(retry.delivery.id,id);await deliverInvoiceMail(id);
  assert.equal(mail.length,before+2);assert.deepEqual(mail.at(-1),mail.at(-2));
  const accepted=(await sql`select * from cms_invoice_mail_deliveries where id=${id}`)[0];assert.equal(accepted.status,'accepted');assert.equal(accepted.snapshot_bytes,row.snapshot_bytes);
  await deliverInvoiceMail(id);assert.equal(mail.length,before+2);
  const resent=await send(first);assert.notEqual(resent.delivery.id,id);const [newRow]=await sql`select * from cms_invoice_mail_deliveries where id=${resent.delivery.id}`,newFrozen=JSON.parse(newRow.snapshot_bytes);
  assert.equal(newFrozen.financialHash,frozen.financialHash);assert.equal(newFrozen.attemptId,frozen.attemptId);assert.equal(newFrozen.paymentUrl,frozen.paymentUrl);assert.notEqual(newFrozen.message.messageId,frozen.message.messageId);
  await deliverInvoiceMail(resent.delivery.id);assert.notEqual(mail.at(-1)!.key,mail.at(-2)!.key);
  const [firstReceipt]=await sql`select metadata->'providerIds'->>0 as provider_id from cms_audit where action='invoice-mail-accepted' and request_id=${id} order by created_at desc limit 1`,[latestReceipt]=await sql`select metadata->'providerIds'->>0 as provider_id from cms_audit where action='invoice-mail-accepted' and request_id=${resent.delivery.id} order by created_at desc limit 1`;
  const [canonicalBefore]=await sql`select data,version from cms_sponsor_records where id=${first.sourceId}`,deliveryBefore=await sql`select * from cms_invoice_mail_deliveries where source_id=${first.sourceId} order by id`;
  await webhookEvent('email.bounced',firstReceipt.provider_id,frozen.message.messageId);
  await webhookEvent('email.clicked',latestReceipt.provider_id,newFrozen.message.messageId);
  assert.equal((await send(first,intent)).delivery.id,id,'Replaying the original operation still returns its original receipt after a later resend');
  const summary=await GET(request(admin.cookie,undefined,undefined,'?'+new URLSearchParams({sourceKind:first.sourceKind,sourceId:first.sourceId})));assert.equal(summary.status,200);assert.equal(summary.headers.get('cache-control'),'private, no-store');const detail=await summary.json();assert.ok(!JSON.stringify(detail).includes('snapshot_bytes'));assert.equal(detail.deliveries.find((row:any)=>row.id===id).webhook.status,'bounced');assert.equal(detail.deliveries.find((row:any)=>row.id===resent.delivery.id).webhook.status,'clicked');
  const overview=await workspaceRead(new Request(new URL('/api/cms/sponsor-workspace?mode=donors',base),{headers:{cookie:admin.cookie}})),view=overview.state.sponsorship!.donors!.invoices.find(invoice=>invoice.id===first.sourceId)!;
  assert.equal(overview.abilities.settings,true,'Central settings rights survive the donor role projection');
  assert.equal(view.mailDelivery?.status,'accepted');assert.equal(view.mailDelivery?.webhook?.status,'clicked','Overview follows the latest intentional mailing rather than an older bounced delivery');
  const wrongKind=structuredClone(first.invoice);await enrichInvoiceMailStatuses(sql,[wrongKind],'sponsors');assert.equal(wrongKind.mailDelivery,undefined);
  assert.deepEqual((await sql`select data,version from cms_sponsor_records where id=${first.sourceId}`)[0],canonicalBefore);assert.deepEqual(await sql`select * from cms_invoice_mail_deliveries where source_id=${first.sourceId} order by id`,deliveryBefore);
  await assertArchive(first);
 });
 await t.test('concurrent replay of one operation renews an expired payment once and queues one mail',async()=>{
  const source=await donor(),initial=await createInvoicePayment(request(admin.cookie),{operationId:randomUUID(),sourceKind:source.sourceKind,sourceId:source.sourceId,expectedMode:'live'},{resolveRoute:async()=>resolved as any,readConfiguration:async()=>resolved as any,transport});
  provider.get(initial.providerId!)!.status='expired';const keysBefore=createdBodies.size;
  const intent=input(source),[one,two]=await Promise.all([send(source,intent),send(source,intent)]);assert.equal(one.delivery.id,two.delivery.id);
  assert.equal(createdBodies.size,keysBefore+1);const attempts=await sql`select id,status from cms_mollie_payment_attempts where source_id=${source.sourceId}`;assert.equal(attempts.length,2);assert.equal(attempts.filter(row=>row.status==='open').length,1);
  assert.equal((await sql`select id from cms_invoice_mail_deliveries where source_id=${source.sourceId}`).length,1);
  const before=mail.length;await Promise.all([deliverInvoiceMail(one.delivery.id),deliverInvoiceMail(one.delivery.id)]);assert.equal(mail.length,before+1);await assertArchive(source);
 });
 await t.test('durable invoice links survive expired checkout, never create on GET and renew once under concurrent explicit POSTs',async()=>{
  const source=await donor(),intent=await send(source),[delivery]=await sql`select * from cms_invoice_mail_deliveries where id=${intent.delivery.id}`,data=JSON.parse(delivery.snapshot_bytes),token=new URL(data.paymentUrl).hash.slice(6),[link]=await sql`select * from cms_invoice_payment_links where source_id=${source.sourceId}`;
  assert.equal(token,link.id+'.'+link.capability);assert.equal(link.capability.length,43);
  const readerRole='invoice-donor-reader-'+randomUUID();await sql`insert into cms_roles(id,name,team_scoped) values (${readerRole},'Fictieve alleen-lezen donateurrol',false)`;await sql`insert into cms_grants(role_id,module,action) values (${readerRole},'donors','read')`;const reader=await actor(readerRole);
  const readerWorkspace=await workspaceRead(new Request(new URL('/api/cms/sponsor-workspace?mode=donors',base),{headers:{cookie:reader.cookie}}));assert.equal(readerWorkspace.abilities.settings,false);
  const readonlyPdf=Buffer.from(await (await donorInvoiceDownload(request(reader.cookie),source.sourceId)).arrayBuffer()).toString('latin1');assert.ok(!readonlyPdf.includes('#code='));assert.ok(!readonlyPdf.includes(link.capability));
  const authorizedPdf=Buffer.from(await (await donorInvoiceDownload(request(admin.cookie),source.sourceId)).arrayBuffer()).toString('latin1');assert.ok(authorizedPdf.includes(data.paymentUrl));
  const calls=createCalls,gets=providerGets,count=(await sql`select count(*)::int as n from cms_invoice_payment_links`)[0].n;
  const readable=await paymentEntryGet(entryRequest(token));assert.equal(readable.status,200);assert.equal(readable.headers.get('cache-control'),'private, no-store');assert.equal(readable.headers.get('referrer-policy'),'no-referrer');
  const view=await readable.json();assert.deepEqual(Object.keys(view.invoice).sort(),['number','status','totalCents']);assert.equal(view.payment.canPay,true);assert.ok(!JSON.stringify(view).includes(source.invoice.recipient.email));assert.ok(!JSON.stringify(view).includes(token));
  const [attempt]=await sql`select * from cms_mollie_payment_attempts where source_id=${source.sourceId}`;provider.get(attempt.provider_id)!.status='expired';
  await paymentEntryGet(entryRequest(token));assert.equal(createCalls,calls);assert.equal(providerGets,gets,'Read-side views and scanners never fetch Mollie');
  assert.equal(await invoicePaymentUrl(sql,{sourceKind:source.sourceKind,sourceId:source.sourceId},source.invoice),data.paymentUrl);assert.equal((await sql`select count(*)::int as n from cms_invoice_payment_links`)[0].n,count,'PDF download does not issue capabilities');
  assert.equal((await paymentEntryPost(entryRequest(token,true,'https://evil.example.invalid'))).status,403);assert.equal(providerGets,gets);
  assert.equal((await paymentEntryGet(entryRequest(link.id+'.'+'a'.repeat(43)))).status,410);assert.equal(providerGets,gets);
  const keys=createdBodies.size,responses=await Promise.all([paymentEntryPost(entryRequest(token,true)),paymentEntryPost(entryRequest(token,true))]);assert.ok(responses.some(response=>response.status===200));assert.ok(responses.every(response=>[200,409].includes(response.status)));
  assert.equal(createdBodies.size,keys+1,'One closed predecessor produces only one new provider idempotency key');
  const attempts=await sql`select * from cms_mollie_payment_attempts where source_id=${source.sourceId} order by created_at,id`;assert.equal(attempts.length,2);assert.equal(attempts.filter(row=>row.status==='open').length,1);
  const open=attempts.find(row=>row.status==='open')!,checkout='https://www.mollie.com/checkout/select-method/'+open.provider_id;
  for(const response of responses)if(response.status===200)assert.equal((await response.json()).checkoutUrl,checkout);
  assert.equal((await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${delivery.id}`)[0].snapshot_bytes,delivery.snapshot_bytes);await deliverInvoiceMail(delivery.id);await assertArchive(source);
  const keysAfter=createdBodies.size;provider.get(open.provider_id)!.status='pending';const pending=await paymentEntryPost(entryRequest(token,true));assert.equal(pending.status,409);assert.equal(createdBodies.size,keysAfter);assert.equal((await (await paymentEntryGet(entryRequest(token))).json()).payment.canPay,false);
  provider.get(open.provider_id)!.status='paid';// Simulate provider confirmation arriving before the local callback.
  await sql`update cms_mollie_payment_attempts set status='open',provider_status='open' where id=${open.id}`;
  const paid=await paymentEntryPost(entryRequest(token,true));assert.equal(paid.status,409);assert.equal((await paid.json()).code,'invoice-payment-paid');assert.equal(createdBodies.size,keysAfter);
  const settled=await (await paymentEntryGet(entryRequest(token))).json();assert.equal(settled.invoice.status,'paid');assert.equal(settled.payment.canPay,false);await assertArchive(source);
 });
 await t.test('legacy frozen mail remains byte-for-byte unchanged and unsafe retry requires a new durable mailing',async()=>{
  const source=await donor(),intent=await send(source),[newDelivery]=await sql`select * from cms_invoice_mail_deliveries where id=${intent.delivery.id}`,data=JSON.parse(newDelivery.snapshot_bytes),[attempt]=await sql`select * from cms_mollie_payment_attempts where source_id=${source.sourceId}`;
  const legacyId=randomUUID(),pdf=await buildDonorInvoicePdf(source.invoice,{paymentUrl:attempt.checkout_url}),message={...data.message,messageId:'invoice-mail-'+legacyId,text:data.message.text.replaceAll(data.paymentUrl,attempt.checkout_url),html:data.message.html.replaceAll(data.paymentUrl,attempt.checkout_url),attachments:[{...data.message.attachments[0],content:Buffer.from(pdf).toString('base64')}]},snapshotBytes=JSON.stringify({...data,paymentUrl:attempt.checkout_url,pdfHash:digest(pdf),message});
  await sql`insert into cms_invoice_mail_deliveries(id,operation_id,actor_id,source_kind,source_id,snapshot_bytes,snapshot_hash) values (${legacyId}::uuid,${randomUUID()}::uuid,${admin.id},${source.sourceKind},${source.sourceId},${snapshotBytes},${digest(snapshotBytes)})`;deliveries.push(legacyId);
  const catalog=structuredClone(settings.environments.live.catalog),gets=providerGets;
  settings.environments.live.catalog.balances.push({...catalog.balances[0],id:'bal_changedfixture'});settings.environments.live.catalog.links[0].balanceId='bal_changedfixture';await saveConfiguration();
  try{await assert.rejects(send(source,input(source,'retry',legacyId)),(error:any)=>error.code==='invoice-mail-payment');assert.equal(providerGets,gets,'An old open checkout cannot be retried after its frozen route changed');}finally{settings.environments.live.catalog=catalog;await saveConfiguration();}
  provider.get(attempt.provider_id)!.status='expired';await assert.rejects(deliverInvoiceMail(legacyId),(error:any)=>error.code==='invoice-mail-payment');
  assert.equal((await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${legacyId}`)[0].snapshot_bytes,snapshotBytes);
  const summary=await (await GET(request(admin.cookie,undefined,undefined,'?'+new URLSearchParams({sourceKind:source.sourceKind,sourceId:source.sourceId})))).json();assert.equal(summary.deliveries.find((row:any)=>row.id===legacyId).paymentLink,'checkout');assert.equal(summary.deliveries.find((row:any)=>row.id===legacyId).retrySafe,false);assert.equal(summary.deliveries.find((row:any)=>row.id===newDelivery.id).retrySafe,true);
  await deliverInvoiceMail(newDelivery.id);assert.equal((await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${newDelivery.id}`)[0].snapshot_bytes,newDelivery.snapshot_bytes,'A durable mail remains deliverable after its original checkout expires');await assertArchive(source);
 });
 await t.test('private immutable capability storage, revocation, issuer rights and archived financial identity remain enforced',async()=>{
  const source=await donor(),intent=await send(source),[delivery]=await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${intent.delivery.id}`,token=new URL(JSON.parse(delivery.snapshot_bytes).paymentUrl).hash.slice(6),[link]=await sql`select * from cms_invoice_payment_links where source_id=${source.sourceId}`;
  const [access]=await inspection`select c.relrowsecurity,has_table_privilege('anon','cms_invoice_payment_links','select') as anon,has_table_privilege('authenticated','cms_invoice_payment_links','select') as authenticated,has_table_privilege('service_role','cms_invoice_payment_links','select') as service from pg_class c where c.oid='cms_invoice_payment_links'::regclass`;
  assert.equal(access.relrowsecurity,true);assert.equal(access.anon,false);assert.equal(access.authenticated,false);assert.equal(access.service,false);
  await assert.rejects(inspection.begin(async tx=>{await tx`set local role anon`;await tx`select capability from cms_invoice_payment_links`;}),(error:any)=>error.code==='42501');
  await assert.rejects(inspection`update cms_invoice_payment_links set capability=${'a'.repeat(43)} where id=${link.id}`,/onveranderlijk/);await assert.rejects(inspection`delete from cms_invoice_payment_links where id=${link.id}`,/bewaard/);
  const cancelledSource=await donor(),cancelledIntent=await send(cancelledSource),[cancelledDelivery]=await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${cancelledIntent.delivery.id}`,cancelledToken=new URL(JSON.parse(cancelledDelivery.snapshot_bytes).paymentUrl).hash.slice(6);
  const gets=providerGets,creates=createCalls;let authorizedGets=gets;
  const replacement=await actor('admin');
  await sql`update cms_memberships set active=false where user_id=${admin.id}`;
  try{
   assert.equal((await paymentEntryGet(entryRequest(token))).status,410);assert.equal((await paymentEntryPost(entryRequest(token,true))).status,410);
   const body=input(source),reissued=await requestInvoiceMail(request(replacement.cookie,body),body,runtime);deliveries.push(reissued.delivery.id);const [issued]=await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${reissued.delivery.id}`,replacementToken=new URL(JSON.parse(issued.snapshot_bytes).paymentUrl).hash.slice(6);
   authorizedGets=providerGets;
   assert.notEqual(replacementToken,token);assert.equal((await paymentEntryGet(entryRequest(replacementToken))).status,200);assert.equal((await paymentEntryGet(entryRequest(token))).status,410,'A new authorized issuance never revives a former issuer link');
  }finally{await sql`update cms_memberships set active=true where user_id=${admin.id}`;}
  const [record]=await sql`select data from cms_sponsor_records where id=${source.sourceId}`;
  await sql`update cms_sponsor_records set data=data||${sql.json({status:'cancelled'})}::jsonb where id=${cancelledSource.sourceId}`;
  const cancelled=await (await paymentEntryGet(entryRequest(cancelledToken))).json();assert.equal(cancelled.invoice.status,'cancelled');assert.equal(cancelled.payment.canPay,false);assert.equal((await paymentEntryPost(entryRequest(cancelledToken,true))).status,409);
  await assert.rejects(sql`update cms_sponsor_records set data=data||${sql.json({dueDate:'2026-12-28'})}::jsonb where id=${source.sourceId}`,/onveranderlijk/);
  const mismatched={id:randomUUID(),capability:randomBytes(32).toString('base64url')};
  await sql`insert into cms_invoice_payment_links(id,source_kind,source_id,financial_hash,created_by,capability) values (${mismatched.id}::uuid,${source.sourceKind},${source.sourceId},${digest('mismatched-fixture-'+randomUUID())},${admin.id},${mismatched.capability})`;
  const mismatchedToken=mismatched.id+'.'+mismatched.capability;assert.equal((await paymentEntryGet(entryRequest(mismatchedToken))).status,410);assert.equal((await paymentEntryPost(entryRequest(mismatchedToken,true))).status,410);
  assert.deepEqual((await sql`select data from cms_sponsor_records where id=${source.sourceId}`)[0].data,record.data);const original=await (await paymentEntryGet(entryRequest(token))).json();assert.equal(original.invoice.status,'open');assert.equal(original.payment.canPay,true);await assertArchive(cancelledSource);
  await sql`update cms_invoice_payment_links set revoked_at=now() where id=${link.id}`;assert.equal((await paymentEntryGet(entryRequest(token))).status,410);assert.equal((await paymentEntryPost(entryRequest(token,true))).status,410);
  await assert.rejects(inspection`update cms_invoice_payment_links set revoked_at=null where id=${link.id}`,/onveranderlijk/);
  assert.equal(providerGets,authorizedGets,'Read-side, invalid and revoked requests never contact the provider');assert.equal(createCalls,creates);assert.equal((await sql`select count(*)::int as n from cms_audit where metadata::text like ${'%'+link.capability+'%'}`)[0].n,0);await assertArchive(source);
 });
 await t.test('a different authorized sender issues its own durable link and later PDF downloads find that issuer',async()=>{
  const source=await donor();await createInvoicePayment(request(admin.cookie),{operationId:randomUUID(),sourceKind:source.sourceKind,sourceId:source.sourceId,expectedMode:'live'},{resolveRoute:async()=>resolved as any,readConfiguration:async()=>resolved as any,transport});
  const [unissued]=await sql`select count(*)::int as n from cms_invoice_payment_links where source_id=${source.sourceId}`;assert.equal(unissued.n,0);const noLink=await donorInvoiceDownload(request(admin.cookie),source.sourceId);assert.ok(!Buffer.from(await noLink.arrayBuffer()).toString('latin1').includes('#code='));assert.equal((await sql`select count(*)::int as n from cms_invoice_payment_links where source_id=${source.sourceId}`)[0].n,0);
  const sender=await actor('admin'),body=input(source),sent=await requestInvoiceMail(request(sender.cookie,body),body,runtime);deliveries.push(sent.delivery.id);
  const [delivery]=await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${sent.delivery.id}`,data=JSON.parse(delivery.snapshot_bytes),[link]=await sql`select * from cms_invoice_payment_links where source_id=${source.sourceId}`;assert.equal(link.created_by,sender.id);
  assert.equal(await invoicePaymentUrl(sql,{sourceKind:source.sourceKind,sourceId:source.sourceId},source.invoice),data.paymentUrl);
  const download=await donorInvoiceDownload(request(admin.cookie),source.sourceId);assert.ok(Buffer.from(await download.arrayBuffer()).toString('latin1').includes(data.paymentUrl));await assertArchive(source);
 });
 await t.test('a contradictory late paid observation after renewal blocks every payment surface for manual review',async()=>{
  const source=await donor(),intent=await send(source),[delivery]=await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${intent.delivery.id}`,token=new URL(JSON.parse(delivery.snapshot_bytes).paymentUrl).hash.slice(6),[old]=await sql`select * from cms_mollie_payment_attempts where source_id=${source.sourceId}`;
  provider.get(old.provider_id)!.status='expired';assert.equal((await paymentEntryPost(entryRequest(token,true))).status,200);
  provider.get(old.provider_id)!.status='paid';await processMollieWebhook(old.provider_id);
  const rows=await sql`select * from cms_mollie_payment_attempts where source_id=${source.sourceId} order by created_at,id`,latest=rows.find(row=>row.id!==old.id)!;assert.equal(rows.length,2);assert.equal(rows.find(row=>row.id===old.id)!.status,'expired');assert.equal(rows.find(row=>row.id===old.id)!.provider_status,'paid');assert.equal(latest.status,'review');assert.equal(latest.error_code,'financial-review-required');
  assert.equal((await sql`select data->>'status' as status from cms_sponsor_records where id=${source.sourceId}`)[0].status,'open');
  const publicView=await (await paymentEntryGet(entryRequest(token))).json();assert.equal(publicView.payment.canPay,false);assert.equal((await paymentEntryPost(entryRequest(token,true))).status,409);
  const statusUrl=new URL('/api/sponsorship/payments?'+new URLSearchParams({sourceKind:source.sourceKind,sourceId:source.sourceId}),base),staff=await readInvoicePayment(new Request(statusUrl,{headers:{cookie:admin.cookie}}));assert.equal(staff.attempt?.status,'review');assert.equal(staff.attempt?.checkoutUrl,null);
  await assert.rejects(createInvoicePayment(request(admin.cookie),{operationId:randomUUID(),sourceKind:source.sourceKind,sourceId:source.sourceId,expectedMode:'live'}),(error:any)=>error.code==='payment-review');await assert.rejects(send(source),(error:any)=>error.code==='invoice-mail-payment');assert.equal(await invoicePaymentUrl(sql,{sourceKind:source.sourceKind,sourceId:source.sourceId},source.invoice),undefined);await assertArchive(source);
 });
 await t.test('sponsor invoices use the captured billing address and a direct clickable payment PDF',async()=>{
  const source=await sponsor(),result=await send(source),[row]=await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${result.delivery.id}`,frozen=JSON.parse(row.snapshot_bytes);
  assert.equal(frozen.message.to[0],'administratie@example.invalid');assert.ok(Buffer.from(frozen.message.attachments[0].content,'base64').toString('latin1').includes('/URI ('+frozen.paymentUrl+')'));
  const before=mail.length;await deliverInvoiceMail(result.delivery.id);assert.equal(mail.length,before+1);
  const [receipt]=await sql`select metadata->'providerIds'->>0 as provider_id from cms_audit where action='invoice-mail-accepted' and request_id=${result.delivery.id} order by created_at desc limit 1`;
  await webhookEvent('email.delivered',receipt.provider_id,frozen.message.messageId);
  const overview=await workspaceRead(new Request(new URL('/api/cms/sponsor-workspace?mode=sponsorship',base),{headers:{cookie:admin.cookie}}));assert.equal(overview.state.sponsorship!.invoices.find(invoice=>invoice.id===source.sourceId)?.mailDelivery?.webhook?.status,'delivered');
  assert.equal(overview.abilities.settings,true);
  const financialView=overview.state.sponsorship!.invoices.find(invoice=>invoice.id===source.sourceId)!;
  assert.ok(financialView.payment?.providerId);assert.ok(financialView.payment?.checkoutUrl?.startsWith('https://www.mollie.com/checkout/'));assert.ok(frozen.paymentUrl.startsWith(new URL('/betaling/factuur',base).href+'#code='));
  const readerRole='invoice-webhook-reader-'+randomUUID();await sql`insert into cms_roles(id,name,team_scoped) values (${readerRole},'Fictieve alleen-lezen sponsorrol',false)`;await sql`insert into cms_grants(role_id,module,action) values (${readerRole},'sponsors','read')`;
  const reader=await actor(readerRole),readOnly=await workspaceRead(new Request(new URL('/api/cms/sponsor-workspace?mode=sponsorship',base),{headers:{cookie:reader.cookie}})),readOnlyView=readOnly.state.sponsorship!.invoices.find(invoice=>invoice.id===source.sourceId)!;
  assert.equal(readOnly.abilities.settings,false);
  assert.equal(readOnlyView.payment?.status,financialView.payment?.status);assert.equal(readOnlyView.payment?.providerId,null);assert.equal(readOnlyView.payment?.checkoutUrl,null);assert.equal(readOnlyView.mailDelivery?.webhook?.status,'delivered');
  const readerPdf=Buffer.from(await (await sponsorInvoiceDownload(request(reader.cookie),source.sourceId)).arrayBuffer()).toString('latin1');assert.ok(!readerPdf.includes('#code='));assert.ok(!readerPdf.includes(new URL(frozen.paymentUrl).hash.slice(6)));
  const adminPdf=Buffer.from(await (await sponsorInvoiceDownload(request(admin.cookie),source.sourceId)).arrayBuffer()).toString('latin1');assert.ok(adminPdf.includes(frozen.paymentUrl));
  assert.equal((await sql`select data->>'status' as status from cms_sponsor_records where id=${source.sourceId}`)[0].status,'open');
 });
 await t.test('the legacy single donor-mail command uses the same delivery service and original operation',async()=>{
  const source=await donor(),[record]=await sql`select version from cms_sponsor_records where id=${source.sourceId}`,operationId=randomUUID(),key='record:'+source.sourceId;
  const body={operationId,mode:'donors',companyId:'',versions:{[key]:Number(record.version)},commands:[{name:'sendDonorInvoice',args:[source.sourceId],offset:0}]};
  const result=await workspaceCommands(request(admin.cookie,body),body);deliveries.push(result.delivery.id);
  assert.equal(result.delivery.status,'queued');assert.equal(result.versions[key],Number(record.version)+1);
  const replay=await workspaceCommands(request(admin.cookie,body),body);assert.equal(replay.delivery.id,result.delivery.id);
  assert.equal((await sql`select id from cms_invoice_mail_deliveries where operation_id=${operationId}::uuid`).length,1);
  const [row]=await sql`select snapshot_bytes from cms_invoice_mail_deliveries where id=${result.delivery.id}`,frozen=JSON.parse(row.snapshot_bytes);
  assert.ok(frozen.message.text.includes(frozen.paymentUrl));assert.ok(Buffer.from(frozen.message.attachments[0].content,'base64').toString('latin1').includes('/URI ('+frozen.paymentUrl+')'));
  const before=mail.length;await deliverInvoiceMail(result.delivery.id);assert.equal(mail.length,before+1);await assertArchive(source);
 });
 await t.test('disabling a configured stream blocks queued delivery and retry and removes the download payment link',async()=>{
  const source=await donor(),result=await send(source),stream=settings.environments.live.streams.find(row=>row.code==='donations')!,before=mail.length,gets=providerGets;
  stream.enabled=false;await saveConfiguration();
  try{
   await assert.rejects(deliverInvoiceMail(result.delivery.id),(error:any)=>error.code==='mollie-route-unavailable');
   await assert.rejects(send(source,input(source,'retry',result.delivery.id)),(error:any)=>error.code==='mollie-route-unavailable');
   assert.equal(await invoicePaymentUrl(sql,{sourceKind:source.sourceKind,sourceId:source.sourceId},source.invoice),undefined);
   const response=await donorInvoiceDownload(request(admin.cookie),source.sourceId);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from(source.archived));
   assert.equal(mail.length,before);assert.equal(providerGets,gets);await assertArchive(source);
  }finally{stream.enabled=true;await saveConfiguration();}
  assert.equal((await send(source,input(source,'retry',result.delivery.id))).delivery.id,result.delivery.id);await deliverInvoiceMail(result.delivery.id);assert.equal(mail.length,before+1);
 });
 await t.test('paid invoices block requests and provider-confirmed payment cancels queued mail without changing the archive',async()=>{
  const source=await donor(),result=await send(source),[attempt]=await sql`select provider_id from cms_mollie_payment_attempts where source_id=${source.sourceId}`;
  provider.get(attempt.provider_id)!.status='paid';const before=mail.length;
  await assert.rejects(deliverInvoiceMail(result.delivery.id),(error:any)=>error.code==='invoice-mail-status');
  assert.equal(mail.length,before);assert.equal((await sql`select status from cms_invoice_mail_deliveries where id=${result.delivery.id}`)[0].status,'cancelled');
  assert.equal((await sql`select data->>'status' as status from cms_sponsor_records where id=${source.sourceId}`)[0].status,'paid');
  const gets=providerGets;await assert.rejects(send(source),(error:any)=>error.code==='invoice-mail-status');assert.equal(providerGets,gets);await assertArchive(source);
 });
});
