import {createHash} from 'node:crypto';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {assertLocalSupabaseTests,authPost,authCookies} from '../helpers/supabase-auth';
import {capturedEmailCode} from '../helpers/email-code';
import {getAuth,deliverEmailCode} from '../../lib/server/auth';
import {sqlClient,closeDb} from '../../db';
import {workspaceCommands} from '../../lib/server/sponsor-commands';
import {workspaceRead} from '../../lib/server/sponsor-workspace';
import {readSponsorConcepts,requestSponsorConcept,deliverSponsorConcept} from '../../lib/server/sponsor-concepts';
import {readSponsorAgreementComposer,requestSponsorAgreementDelivery,deliverSponsorAgreementDelivery} from '../../lib/server/sponsor-agreement-composer';
import {getSponsorBusinessDetails,createDefaultSponsorContractTemplate,readSponsorContractTemplates} from '../../lib/cms/sponsorship';
import {GET,POST,DELETE} from '../../app/api/sponsorship/[...path]/route';
import {getObject,putObject} from '../../lib/server/storage';
import type {Sponsor} from '../../lib/cms/sponsorship-types';
import type {SponsorMailAttachment} from '../../lib/cms/sponsor-mail-attachments';

assertLocalSupabaseTests();const sql=sqlClient();after(closeDb);
const base=process.env.APP_BASE_URL!,origin=new URL(base).origin,agent='mail-attachment-test-'+crypto.randomUUID();
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const pdf=(text:string)=>Buffer.from('%PDF-1.4\n% Fictitious private attachment '+text+'\n%%EOF\n');
const mailKinds=['sponsor-concept-mail','sponsor-agreement-delivery-mail','sponsor-concept-mail-attachments-v1','sponsor-agreement-delivery-mail-attachments-v1'];
function request(cookie:string,path='/api/cms/sponsor-workspace?mode=sponsorship',body?:unknown){return new Request(new URL(path,base),{method:body===undefined?'GET':'POST',headers:{cookie,origin,'content-type':'application/json','user-agent':agent},...(body===undefined?{}:{body:JSON.stringify(body)})});}
async function fixture(role:string){
 const email='attachment-'+crypto.randomUUID()+'@example.invalid',{user}=await getAuth().api.createUser({body:{email,name:'Fictieve bijlagenbeheerder',password:crypto.randomUUID()+crypto.randomUUID()}});await sql`insert into cms_memberships(user_id,role_id) values (${user.id},${role})`;
 const since=Date.now(),response=await authPost('email-code/request',{email});assert.equal(response.status,200);const cookie=authCookies(response),nonce=/duindorp-login=([a-f0-9]{64})/.exec(cookie)?.[1];assert.ok(nonce);
 const operation='login-'+hash(Buffer.from(nonce)),[job]=await sql`select id,payload from cms_jobs where operation_id=${operation}`;assert.ok(job);await deliverEmailCode(job.payload,`<${operation}@duindorp.invalid>`);await sql`update cms_jobs set status='done' where id=${job.id}`;
 const signed=await authPost('email-code/verify',{email,code:await capturedEmailCode(email,since)},cookie);assert.equal(signed.status,200);return {...user,cookie:authCookies(signed)};
}
const company=(id:string,ownerId:string):Sponsor=>({id,name:'Fictieve private bijlagen BV',companyNumber:'12345678',vatNumber:'',address:'Teststraat 1',postalCode:'1234 AB',city:'Den Haag',email:'bijlagen@example.invalid',phone:'',website:'',description:'Uitsluitend lokale integratietest.',logoUrl:'',ownerId,stage:'lead',notes:'',publicProfile:{name:'Fictief',description:'',website:'',logoUrl:''},publicEnabled:false,publicFrom:'',publicUntil:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),demo:false});

test('private sponsor extras: scoped uploads, template defaults, explicit overrides and frozen provider retries for concepts and agreements',async t=>{
 const staff=await fixture('sponsorcommissie'),outsider=await fixture('sponsor'),sponsorId=crypto.randomUUID(),foreignSponsorId=crypto.randomUUID(),owned=[sponsorId,foreignSponsorId];
 const read=()=>workspaceRead(request(staff.cookie));
 async function command(name:string,args:unknown[]){const scope=await read(),body={operationId:crypto.randomUUID(),mode:'sponsorship',companyId:'',versions:scope.versions,commands:[{name,args,offset:0}]};return workspaceCommands(request(staff.cookie,'/api/cms/sponsor-workspace',body),body);}
 async function http(path:string,cookie=staff.cookie,method:'GET'|'POST'|'DELETE'='GET',bytes?:Uint8Array,extra:Record<string,string>={}){
  const url=new URL('/api/sponsorship/'+path,base),parts=url.pathname.slice('/api/sponsorship/'.length).split('/'),handler=method==='GET'?GET:method==='POST'?POST:DELETE;
  return handler(new Request(url,{method,headers:{cookie,origin,'content-type':'application/pdf','x-file-name':encodeURIComponent('Fictieve bijlage.pdf'),'user-agent':agent,...extra},...(bytes?{body:bytes as BodyInit}:{})}),{params:Promise.resolve({path:parts})});
 }
 async function upload(scope:string,bytes:Uint8Array,name:string){const response=await http('mail-attachments?'+scope,staff.cookie,'POST',bytes,{'x-file-name':encodeURIComponent(name)});assert.equal(response.status,200,await response.clone().text());const result=await response.json();assert.ok(result.attachment?.id);return result.attachment as SponsorMailAttachment;}
 async function pause(){await sql`update cms_jobs set run_at='2200-01-01' where status='pending' and kind in ${sql(mailKinds)} and payload->>'deliveryId' in (select id from cms_sponsor_concepts where sponsor_id in ${sql(owned)} union all select id from cms_sponsor_agreement_deliveries where sponsor_id in ${sql(owned)})`;}
 async function assertJobKind(deliveryId:string,expected:string){const jobs=await sql`select kind from cms_jobs where payload->>'deliveryId'=${deliveryId} and kind in ${sql(mailKinds)}`;assert.ok(jobs.length);assert.ok(jobs.every(row=>row.kind===expected));}
 async function assertLegacyRetryUpgraded(deliveryId:string,legacy:string,versioned:string){const id=crypto.randomUUID();await sql`insert into cms_jobs(id,operation_id,kind,payload,run_at) values (${id},${'fictitious-legacy-extra-retry-'+id},${legacy},${sql.json({deliveryId})},'2200-01-01')`;assert.equal((await sql`select kind from cms_jobs where id=${id}`)[0].kind,versioned);}
 for(const id of owned){const value=company(id,staff.id);await command('saveSponsor',[value]);await command('saveSponsorBusinessDetails',[id,{...getSponsorBusinessDetails(value),contactName:'Fictieve directeur',contactFunction:'Eigenaar'},true]);}
 const item={id:crypto.randomUUID(),name:'Fictief bijlagenitem',description:'Eigen fictieve voorraad',kind:'website',priceCents:10000,taxRate:'21',capacity:0,period:'season',active:true};await command('saveSponsorItem',[item]);
 let template={...createDefaultSponsorContractTemplate(),id:crypto.randomUUID(),name:'Fictieve template met standaardbijlage',attachments:[] as SponsorMailAttachment[]};await command('saveSponsorContractTemplate',[template]);
 const otherTemplate={...createDefaultSponsorContractTemplate(),id:crypto.randomUUID(),name:'Fictieve andere template'};await command('saveSponsorContractTemplate',[otherTemplate]);
 const defaultBytes=pdf('template-default-'+crypto.randomUUID()),personalBytes=pdf('only-this-sponsor-'+crypto.randomUUID());
 let defaultFile:SponsorMailAttachment,personalFile:SponsorMailAttachment,foreignFile:SponsorMailAttachment,unselectedFile:SponsorMailAttachment;
 await t.test('upload routes reject anonymous, portal, CSRF, invalid scope, unsupported/disguised files and overlarge bodies',async()=>{
  const path='mail-attachments?sponsorId='+sponsorId;
  assert.equal((await http(path,'','POST',defaultBytes)).status,401);assert.equal((await http(path,outsider.cookie,'POST',defaultBytes)).status,403);
  assert.equal((await http(path,staff.cookie,'POST',defaultBytes,{origin:'https://cross-site.example.invalid'})).status,403);
  for(const scope of ['', '?sponsorId='+sponsorId+'&templateId='+template.id, '?sponsorId=../../other'])assert.equal((await http('mail-attachments'+scope,staff.cookie,'POST',defaultBytes)).status,422);
  assert.equal((await http('mail-attachments?sponsorId='+crypto.randomUUID(),staff.cookie,'POST',defaultBytes)).status,404);
  for(const [bytes,mime] of [[Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),'application/pdf'],[defaultBytes,'text/html'],[defaultBytes,'image/png']] as const)assert.equal((await http(path,staff.cookie,'POST',bytes,{'content-type':mime})).status,422);
  assert.equal((await http(path,staff.cookie,'POST',new Uint8Array(5*1024*1024+1))).status,413);
  defaultFile=await upload('templateId='+template.id,defaultBytes,'Voorwaarden éérste versie.pdf');personalFile=await upload('sponsorId='+sponsorId,personalBytes,'Aanvulling persoonlijke afspraak.pdf');foreignFile=await upload('sponsorId='+foreignSponsorId,pdf('foreign'),'Andere sponsor.pdf');unselectedFile=await upload('templateId='+otherTemplate.id,pdf('other-template'),'Niet geselecteerde template.pdf');
  template={...template,attachments:[defaultFile]};await command('saveSponsorContractTemplate',[template]);await command('saveSponsorContractTemplate',[{...otherTemplate,attachments:[unselectedFile]}]);
 });
 await t.test('stored originals are private, immutable, hash checked and excluded from public/download fallback routes',async()=>{
  const download=await http('mail-attachments/'+personalFile.id);assert.equal(download.status,200);assert.equal(download.headers.get('cache-control'),'private, no-store');assert.equal(download.headers.get('x-content-type-options'),'nosniff');assert.equal(hash(new Uint8Array(await download.arrayBuffer())),hash(personalBytes));
  for(const method of ['GET','DELETE'] as const){assert.equal((await http('mail-attachments/'+personalFile.id,'',method)).status,401);assert.equal((await http('mail-attachments/'+personalFile.id,outsider.cookie,method)).status,403);}
  for(const path of ['logos/','files/','previews/'])assert.notEqual((await http(path+personalFile.id,'')).status,200);
  const [record]=await sql`select * from cms_sponsor_mail_attachments where id=${personalFile.id}`;assert.ok(record);assert.equal(record.file_hash,hash(personalBytes));assert.equal(Number(record.bytes),personalBytes.length);
  await assert.rejects(sql`update cms_sponsor_mail_attachments set file_hash=${'0'.repeat(64)} where id=${personalFile.id}`);
  const [rls]=await sql`select relrowsecurity from pg_class where oid='cms_sponsor_mail_attachments'::regclass`;assert.equal(rls.relrowsecurity,true);
  for(const role of ['anon','authenticated','service_role']){const [permissions]=await sql`select has_table_privilege(${role},'cms_sponsor_mail_attachments','SELECT') as allowed`;assert.equal(permissions.allowed,false,role+' cannot bypass server file access');}
 });
 await command('createSponsorProposal',[sponsorId,'','proposal']);let proposal=(await read()).state.sponsorship!.proposals.find(row=>row.sponsorId===sponsorId)!;
 await command('saveSponsorProposal',[{...proposal,templateId:template.id,name:'Fictief bijlagenvoorstel',lines:[{id:crypto.randomUUID(),itemId:item.id,name:item.name,description:item.description,quantity:1,unitPriceCents:10000,taxRate:'21'}]}]);proposal=(await read()).state.sponsorship!.proposals.find(row=>row.id===proposal.id)!;
 const conceptPreview=()=>readSponsorConcepts(request(staff.cookie),proposal.id),agreementPreview=()=>readSponsorAgreementComposer(request(staff.cookie,'/api/sponsorship/agreement-composer?proposalId='+proposal.id));
 const conceptBody=async(extra:Record<string,unknown>={})=>({action:'create',operationId:crypto.randomUUID(),expectedHash:(await conceptPreview()).source!.documentHash,recipient:'bijlagen@example.invalid',subject:'Fictief conceptbijlagen '+crypto.randomUUID(),message:'Fictieve begeleidende tekst.',...extra});
 const agreementBody=async(extra:Record<string,unknown>={})=>({action:'create',operationId:crypto.randomUUID(),target:{proposalId:proposal.id},expectedHash:(await agreementPreview()).source!.documentHash,recipient:'bijlagen@example.invalid',subject:'Fictief overeenkomstbijlagen '+crypto.randomUUID(),message:'Fictieve overeenkomsttekst.',...extra});
 await t.test('only selected template defaults or this sponsor files can be frozen; malformed/raw content never becomes an attachment',async()=>{
  const a=await conceptPreview(),b=await agreementPreview();assert.deepEqual(a.defaultAttachments,[defaultFile]);assert.deepEqual(b.defaultAttachments,[defaultFile]);
  for(const attachmentIds of [[foreignFile.id],[unselectedFile.id],[crypto.randomUUID()],[personalFile.id,personalFile.id],Array.from({length:6},()=>crypto.randomUUID()),['https://example.invalid/secret.pdf'],['data:application/pdf;base64,JVBERi0=']]){
   await assert.rejects(requestSponsorConcept(request(staff.cookie),proposal.id,await conceptBody({attachmentIds})));
   await assert.rejects(requestSponsorAgreementDelivery(request(staff.cookie),await agreementBody({attachmentIds})));
  }
  for(const extra of [{attachments:[{filename:'arbitrary.pdf',content:defaultBytes.toString('base64')}]},{attachmentIds:[{id:personalFile.id}]},{attachmentIds:null}])await assert.rejects(requestSponsorConcept(request(staff.cookie),proposal.id,await conceptBody(extra)));
  assert.equal((await sql`select id from cms_sponsor_concepts where proposal_id=${proposal.id}`).length,0);assert.equal((await sql`select id from cms_sponsor_records where sponsor_id=${sponsorId} and kind='agreements'`).length,0);
  await assert.rejects(command('saveSponsorContractTemplate',[{...template,attachments:[{...defaultFile,bytes:defaultFile.bytes+1}]}]));
  await assert.rejects(command('saveSponsorContractTemplate',[{...template,attachments:[personalFile]}]));
 });
 await t.test('legacy drafts without a template ID inherit the actual first active template defaults',async()=>{
  const firstActive=readSponsorContractTemplates((await read()).state).find(row=>row.active)!;assert.ok(firstActive);
  try{await command('saveSponsorContractTemplate',[{...firstActive,attachments:[defaultFile]}]);await command('saveSponsorProposal',[{...proposal,templateId:''}]);assert.deepEqual((await conceptPreview()).defaultAttachments,[defaultFile]);assert.deepEqual((await agreementPreview()).defaultAttachments,[defaultFile]);}
  finally{await command('saveSponsorProposal',[proposal]);await command('saveSponsorContractTemplate',[firstActive]);}
 });
 let conceptId='',agreementId='',agreementDeliveryId='';
 const originalFetch=globalThis.fetch,provider:{key:string;body:any}[]=[];let fail=true;
 globalThis.fetch=async(input,init)=>{if(String(input).startsWith(process.env.TEST_MAIL_API_URL!)&&init?.method==='POST'){const body=JSON.parse(String(init.body));if(body.subject.startsWith('Fictief conceptbijlagen ')||body.subject.startsWith('Fictief overeenkomstbijlagen ')){provider.push({key:new Headers(init.headers).get('Idempotency-Key')!,body});if(fail)return new Response('{}',{status:503});}}return originalFetch(input,init);};
 try{
  await t.test('concept omission uses defaults, explicit none removes defaults, and per-mail extras do not edit the template',async()=>{
   const defaultIntent=await requestSponsorConcept(request(staff.cookie),proposal.id,await conceptBody());const noneIntent=await requestSponsorConcept(request(staff.cookie),proposal.id,await conceptBody({attachmentIds:[]}));
   const explicit=await conceptBody({attachmentIds:[defaultFile.id,personalFile.id]}),queued=await requestSponsorConcept(request(staff.cookie),proposal.id,explicit);conceptId=queued.id;assert.equal((await requestSponsorConcept(request(staff.cookie),proposal.id,explicit)).id,conceptId);await pause();
   await assertJobKind(defaultIntent.id,'sponsor-concept-mail-attachments-v1');await assertJobKind(conceptId,'sponsor-concept-mail-attachments-v1');await assertJobKind(noneIntent.id,'sponsor-concept-mail');await assertLegacyRetryUpgraded(conceptId,'sponsor-concept-mail','sponsor-concept-mail-attachments-v1');
   const history=(await conceptPreview()).deliveries;assert.deepEqual(history.find(row=>row.id===defaultIntent.id)!.attachments,[defaultFile]);assert.deepEqual(history.find(row=>row.id===noneIntent.id)!.attachments,[]);assert.deepEqual(history.find(row=>row.id===conceptId)!.attachments,[defaultFile,personalFile]);assert.deepEqual((await read()).state.sponsorship!.contractTemplates!.find(row=>row.id===template.id)!.attachments,[defaultFile]);
   await sql`update cms_sponsor_concepts set status='cancelled' where id in ${sql([defaultIntent.id,noneIntent.id])}`;
  });
  await t.test('queued concept retains exact bytes, filenames and provider key across template edits, deletion and retry',async()=>{
   await assert.rejects(deliverSponsorConcept(conceptId),/niet geaccepteerd/);assert.equal(provider.length,1);
   template={...template,attachments:[]};await command('saveSponsorContractTemplate',[template]);for(const file of [defaultFile,personalFile])assert.equal((await http('mail-attachments/'+file.id,staff.cookie,'DELETE')).status,200);
   await assert.rejects(requestSponsorConcept(request(staff.cookie),proposal.id,await conceptBody({attachmentIds:[personalFile.id]})));
   await requestSponsorConcept(request(staff.cookie),proposal.id,{action:'retry',operationId:crypto.randomUUID(),deliveryId:conceptId});fail=false;await deliverSponsorConcept(conceptId);await deliverSponsorConcept(conceptId);
   assert.equal(provider.length,2);assert.equal(provider[0].key,provider[1].key);assert.deepEqual(provider[0].body,provider[1].body);const extras=provider[1].body.attachments;assert.equal(extras.length,3);assert.match(extras[0].filename,/CONCEPTVOORSTEL/);assert.equal(Buffer.from(extras[0].content,'base64').subarray(0,5).toString(),'%PDF-');
   for(const [index,file,bytes] of [[1,defaultFile,defaultBytes],[2,personalFile,personalBytes]] as const){assert.equal(extras[index].filename,file.name);assert.deepEqual(Buffer.from(extras[index].content,'base64'),bytes);}
   assert.deepEqual((await conceptPreview()).deliveries.find(row=>row.id===conceptId)!.attachments,[defaultFile,personalFile]);assert.deepEqual((await conceptPreview()).defaultAttachments,[]);
  });
  let agreementFile:SponsorMailAttachment,agreementBytes:Buffer;
  await t.test('agreement confirmation freezes the current template defaults alongside its generated PDF',async()=>{
   agreementBytes=pdf('agreement-default-'+crypto.randomUUID());agreementFile=await upload('templateId='+template.id,agreementBytes,'Vaste overeenkomstbijlage.pdf');template={...template,attachments:[agreementFile]};await command('saveSponsorContractTemplate',[template]);
   const preview=await agreementPreview();assert.deepEqual(preview.defaultAttachments,[agreementFile]);const body=await agreementBody(),queued=await requestSponsorAgreementDelivery(request(staff.cookie),body);agreementId=queued.agreementId;agreementDeliveryId=queued.id;assert.equal((await requestSponsorAgreementDelivery(request(staff.cookie),body)).id,queued.id);await pause();
   await assertJobKind(agreementDeliveryId,'sponsor-agreement-delivery-mail-attachments-v1');await assertLegacyRetryUpgraded(agreementDeliveryId,'sponsor-agreement-delivery-mail','sponsor-agreement-delivery-mail-attachments-v1');
   const history=await readSponsorAgreementComposer(request(staff.cookie,'/api/sponsorship/agreement-composer?agreementId='+agreementId));assert.deepEqual(history.deliveries.find(row=>row.id===queued.id)!.attachments,[agreementFile]);
  });
  await t.test('agreement retry remains byte-identical after template default removal and file removal; explicit empty resend excludes defaults',async()=>{
   fail=true;await assert.rejects(deliverSponsorAgreementDelivery(agreementDeliveryId),/niet geaccepteerd/);const first=provider.at(-1)!;
   template={...template,attachments:[]};await command('saveSponsorContractTemplate',[template]);assert.equal((await http('mail-attachments/'+agreementFile.id,staff.cookie,'DELETE')).status,200);
   await requestSponsorAgreementDelivery(request(staff.cookie),{action:'retry',operationId:crypto.randomUUID(),deliveryId:agreementDeliveryId});fail=false;await deliverSponsorAgreementDelivery(agreementDeliveryId);await deliverSponsorAgreementDelivery(agreementDeliveryId);const retried=provider.at(-1)!;
   assert.equal(first.key,retried.key);assert.deepEqual(first.body,retried.body);assert.equal(retried.body.attachments.length,2);assert.equal(Buffer.from(retried.body.attachments[0].content,'base64').subarray(0,5).toString(),'%PDF-');assert.equal(retried.body.attachments[1].filename,agreementFile.name);assert.deepEqual(Buffer.from(retried.body.attachments[1].content,'base64'),agreementBytes);
   const preview=await readSponsorAgreementComposer(request(staff.cookie,'/api/sponsorship/agreement-composer?agreementId='+agreementId));assert.ok(preview.source);const sent=await requestSponsorAgreementDelivery(request(staff.cookie),{action:'create',operationId:crypto.randomUUID(),target:{agreementId},expectedHash:preview.source.documentHash,recipient:'bijlagen@example.invalid',subject:'Fictief overeenkomstbijlagen zonder extras '+crypto.randomUUID(),message:'Bewuste nieuwe verzending.',attachmentIds:[]});await pause();await assertJobKind(sent.id,'sponsor-agreement-delivery-mail');await deliverSponsorAgreementDelivery(sent.id);assert.equal(provider.at(-1)!.body.attachments.length,1);
  });
  await t.test('damaged extra object fails before provider access and restores only its own fixture object',async()=>{
   const bytes=pdf('integrity-original'),file=await upload('sponsorId='+sponsorId,bytes,'Integriteitscontrole.pdf'),preview=await readSponsorAgreementComposer(request(staff.cookie,'/api/sponsorship/agreement-composer?agreementId='+agreementId));assert.ok(preview.source);
   const queued=await requestSponsorAgreementDelivery(request(staff.cookie),{action:'create',operationId:crypto.randomUUID(),target:{agreementId},expectedHash:preview.source.documentHash,recipient:'bijlagen@example.invalid',subject:'Fictief overeenkomstbijlagen integriteit '+crypto.randomUUID(),message:'Alleen lokaal.',attachmentIds:[file.id]});await pause();const [stored]=await sql`select storage_key,mime from cms_sponsor_mail_attachments where id=${file.id}`,original=await getObject(stored.storage_key),before=provider.length;
   await putObject(stored.storage_key,pdf('corrupted-object'),stored.mime);try{await assert.rejects(deliverSponsorAgreementDelivery(queued.id));assert.equal(provider.length,before);assert.equal((await sql`select status from cms_sponsor_agreement_deliveries where id=${queued.id}`)[0].status,'failed');}finally{await putObject(stored.storage_key,original,stored.mime);}
  });
  await t.test('portal/public projections never leak private attachment names, IDs, bytes or storage keys',async()=>{
   const scope=await read();assert.ok(JSON.stringify(scope.state.sponsorship!.conceptDeliveries).includes(defaultFile.name));
   const portal=await workspaceRead(request(outsider.cookie,'/api/sponsorportal/workspace?mode=portal'),true);for(const value of [defaultFile.name,personalFile.name,defaultFile.id,personalFile.id,'storage_key','file_hash'])assert.ok(!JSON.stringify(portal).includes(value));
   const feed=await GET(new Request(new URL('/api/sponsorship/feed',base)),{params:Promise.resolve({path:['feed']})});assert.equal(feed.status,200);const publicText=await feed.text();for(const value of [defaultFile.name,personalFile.name,defaultFile.id,personalFile.id])assert.ok(!publicText.includes(value));
  });
 }finally{globalThis.fetch=originalFetch;await sql`update cms_jobs set status='done',lease_owner=null,lease_until=null where kind in ${sql(mailKinds)} and payload->>'deliveryId' in (select id from cms_sponsor_concepts where sponsor_id in ${sql(owned)} union all select id from cms_sponsor_agreement_deliveries where sponsor_id in ${sql(owned)})`;}
});
