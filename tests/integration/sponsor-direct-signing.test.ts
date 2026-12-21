import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {sqlClient,closeDb} from '../../db';
import {getAuth,deliverEmailCode} from '../../lib/server/auth';
import {workspaceCommands} from '../../lib/server/sponsor-commands';
import {workspaceRead} from '../../lib/server/sponsor-workspace';
import {readSponsorAgreementComposer,requestSponsorAgreementDelivery,deliverSponsorAgreementDelivery} from '../../lib/server/sponsor-agreement-composer';
import {archiveSponsorAgreement,sponsorAgreementDownload} from '../../lib/server/sponsor-files';
import {createDefaultSponsorContractTemplate,getSponsorBusinessDetails} from '../../lib/cms/sponsorship';
import type {Sponsor} from '../../lib/cms/sponsorship-types';
import {GET,POST} from '../../app/api/sponsorship/signing/route';
import {assertLocalSupabaseTests,authCookies,authPost} from '../helpers/supabase-auth';
import {capturedEmailCode} from '../helpers/email-code';

assertLocalSupabaseTests();const sql=sqlClient();after(closeDb);
const base=process.env.APP_BASE_URL!,hash=(value:string)=>createHash('sha256').update(value).digest('hex');
function request(cookie='',path='/api/cms/sponsor-workspace',body?:unknown){return new Request(new URL(path,base),{method:body?'POST':'GET',headers:{cookie,origin:new URL(base).origin,'Content-Type':'application/json','user-agent':'isolated-direct-signing'},...(body?{body:JSON.stringify(body)}:{})});}
async function fixture(role:string){
 const email='direct-staff-'+crypto.randomUUID()+'@example.invalid',{user}=await getAuth().api.createUser({body:{email,name:'Fictieve sponsorcommissie',password:crypto.randomUUID()+crypto.randomUUID()}});await sql`insert into cms_memberships(user_id,role_id) values (${user.id},${role})`;
 const since=Date.now(),response=await authPost('email-code/request',{email}),cookie=authCookies(response),nonce=/duindorp-login=([a-f0-9]{64})/.exec(cookie)?.[1];assert.ok(nonce);
 const operation='login-'+hash(nonce),[job]=await sql`select id,payload from cms_jobs where operation_id=${operation}`;await deliverEmailCode(job.payload,'<'+operation+'@duindorp.invalid>');await sql`update cms_jobs set status='done' where id=${job.id}`;
 const signed=await authPost('email-code/verify',{email,code:await capturedEmailCode(email,since)},cookie);assert.equal(signed.status,200);return {...user,cookie:authCookies(signed)};
}
test('a mailed agreement can be signed without an account, with bounded recipient OTP and normal club countersigning',async t=>{
 const staff=await fixture('sponsorcommissie'),companyId=crypto.randomUUID(),recipient='direct-guest-'+crypto.randomUUID()+'@example.invalid';
 const read=()=>workspaceRead(request(staff.cookie,'/api/cms/sponsor-workspace?mode=sponsorship'));
 async function command(name:string,args:unknown[]){const state=await read();return workspaceCommands(request(staff.cookie),{operationId:crypto.randomUUID(),mode:'sponsorship',companyId:'',versions:state.versions,commands:[{name,args,offset:0}]});}
 const company:Sponsor={id:companyId,name:'Fictieve directe sponsor BV',companyNumber:'12345678',vatNumber:'',address:'Fictiefstraat 1',postalCode:'1234 AB',city:'Den Haag',email:recipient,phone:'',website:'',description:'',logoUrl:'',ownerId:staff.id,stage:'lead',notes:'',publicProfile:{name:'Fictief',description:'',website:'',logoUrl:''},publicEnabled:false,publicFrom:'',publicUntil:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),demo:false};
 await command('saveSponsor',[company]);await command('saveSponsorBusinessDetails',[companyId,{...getSponsorBusinessDetails(company),contactName:'Fictieve directeur',contactFunction:'Directeur',country:'Nederland'},true]);
 const itemId=crypto.randomUUID();await command('saveSponsorItem',[{id:itemId,name:'Fictief direct bord',description:'Afgeschermde lokale controle',kind:'board',priceCents:10000,taxRate:'21',capacity:0,period:'season',active:true}]);
 const template={...createDefaultSponsorContractTemplate(),id:crypto.randomUUID(),name:'Fictieve ondertekenlink'};await command('saveSponsorContractTemplate',[template]);
 const existingProposals=new Set((await read()).state.sponsorship!.proposals.map(row=>row.id));await command('createSponsorProposal',[companyId,'','agreement']);
 const proposal=(await read()).state.sponsorship!.proposals.find(row=>!existingProposals.has(row.id));assert.ok(proposal);assert.equal(proposal.sponsorId,companyId);
 await command('saveSponsorProposal',[{...proposal,templateId:template.id,name:'Fictieve persoonlijke afspraak',startDate:'2055-08-01',endDate:'2056-07-31',season:'2055–2056',lines:[{id:crypto.randomUUID(),itemId,name:'Fictief direct bord',description:'Vaste afspraak',quantity:1,unitPriceCents:10000,taxRate:'21'}],discountCents:0}]);
 const preview=await readSponsorAgreementComposer(request(staff.cookie,'/api/sponsorship/agreement-composer?proposalId='+proposal.id));assert.ok(preview.source);
 const subject='Fictieve directe overeenkomst '+crypto.randomUUID(),input={action:'create',operationId:crypto.randomUUID(),target:{proposalId:proposal.id},expectedHash:preview.source.documentHash,recipient,subject,message:'Beste fictieve sponsor, bekijk onze vaste afspraken.'};
 const delivery=await requestSponsorAgreementDelivery(request(staff.cookie),input);await sql`update cms_jobs set run_at='2200-01-01' where payload->>'deliveryId'=${delivery.id}`;
 const before=await sql`select (select count(*)::int from auth_user) as users,(select count(*)::int from cms_auth_email_sessions) as sessions,(select count(*)::int from cms_sponsor_memberships where sponsor_id=${companyId}) as memberships`;
 const originalFetch=globalThis.fetch,mail:{key:string;body:any}[]=[];let rejectProvider=true;
 globalThis.fetch=async(url,options)=>{if(String(url).startsWith(process.env.TEST_MAIL_API_URL!)&&options?.method==='POST'){const body=JSON.parse(String(options.body));mail.push({key:new Headers(options.headers).get('Idempotency-Key')!,body});if(body.subject===subject&&rejectProvider)return new Response('{}',{status:503});}return originalFetch(url,options);};
 let token='',cookie='',linkId='';
 const call=(action:string,extra:Record<string,unknown>={})=>POST(request(cookie,'/api/sponsorship/signing',{action,...extra}));
 try{
  await t.test('provider retry keeps the identical direct link and PDF; no account is created',async()=>{
   await assert.rejects(deliverSponsorAgreementDelivery(delivery.id));
   const [prepared]=await sql`select * from cms_sponsor_signing_links where source_kind='agreement-delivery' and delivery_id=${delivery.id}`;assert.ok(prepared);linkId=prepared.id;
   assert.equal(prepared.expires_at.getTime()-prepared.created_at.getTime(),90*86400_000);
   rejectProvider=false;await requestSponsorAgreementDelivery(request(staff.cookie),{action:'retry',operationId:crypto.randomUUID(),deliveryId:delivery.id});await deliverSponsorAgreementDelivery(delivery.id);
   assert.equal(mail.length,2);assert.equal(mail[0].key,mail[1].key);assert.deepEqual(mail[0].body,mail[1].body);
   assert.match(mail[1].body.html,/Overeenkomst bekijken en ondertekenen/);assert.match(mail[1].body.text,/Inloggen in het portaal is niet nodig/);
   assert.ok(mail[1].body.text.includes(prepared.expires_at.toLocaleString('nl-NL',{timeZone:'Europe/Amsterdam',dateStyle:'long',timeStyle:'short'})));
   token=/\/sponsorovereenkomst\/ondertekenen#code=([a-f0-9-]{36}\.[a-f0-9]{64})/.exec(mail[1].body.text)?.[1]||'';assert.ok(token);assert.equal(prepared.token_hash,hash(token));assert.ok(!JSON.stringify(prepared).includes(token));
   const [guest]=await sql`select count(*)::int as n from auth_user where lower(email)=${recipient}`;assert.equal(guest.n,0);
  });
  await t.test('anonymous document access uses only a scoped cookie; tampering, expiry and other origins fail',async()=>{
   assert.equal((await GET(request('','/api/sponsorship/signing'))).status,410);
   const broken=token.slice(0,-1)+(token.endsWith('0')?'1':'0');assert.equal((await call('context',{token:broken})).status,410);
   const exchanged=await call('context',{token});assert.equal(exchanged.status,200);const context=await exchanged.json();assert.equal(context.number,(await sql`select data->>'number' as n from cms_sponsor_records where id=${delivery.agreementId}`)[0].n);assert.match(context.html,/Fictieve directe sponsor/);assert.equal(context.canSign,true);
   cookie=authCookies(exchanged);const set=exchanged.headers.getSetCookie();assert.equal(set.length,1);assert.match(set[0],/^duindorp-sponsor-signing=/);assert.match(set[0],/Path=\/api\/sponsorship\/signing/);assert.match(set[0],/HttpOnly/);assert.match(set[0],/SameSite=Strict/);assert.doesNotMatch(set[0],/supabase|sb-/i);
   await assert.rejects(workspaceRead(request(cookie)),(error:any)=>error.status===401);
   const now=Date.now,expiry=Date.parse(context.expiresAt);
   try{
    Date.now=()=>expiry-1;
    assert.equal((await call('context',{token})).status,200);
    Date.now=()=>expiry;
    assert.equal((await call('context',{token})).status,410);
    assert.equal((await GET(request(cookie,'/api/sponsorship/signing'))).status,410);
   }finally{Date.now=now;}
   const foreign=new Request(new URL('/api/sponsorship/signing',base),{method:'POST',headers:{cookie,origin:'https://unrelated.example','Content-Type':'application/json'},body:JSON.stringify({action:'code'})});assert.equal((await POST(foreign)).status,403);
   const pdf=await GET(request(cookie,'/api/sponsorship/signing?pdf=1'));assert.equal(pdf.status,200);assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');assert.equal(pdf.headers.get('Cache-Control'),'private, no-store');
  });
  await t.test('only the frozen recipient receives codes; five wrong codes exhaust the challenge',async()=>{
   const response=await call('code');assert.equal(response.status,200);const {challengeId}=await response.json(),sent=mail.at(-1)!.body,code=/Je code: (\d{8})/.exec(sent.text)?.[1];assert.ok(code);assert.equal(sent.to[0],process.env.TEST_MAIL_TO);
   const [challenge]=await sql`select * from cms_sponsor_signing_challenges where id=${challengeId}`;assert.equal(challenge.email,recipient);assert.equal(challenge.user_id,null);assert.equal(challenge.signing_link_id,linkId);assert.equal(challenge.mail_status,'accepted');
   const proof={challengeId,code:code==='00000000'?'00000001':'00000000',name:'Fictieve directeur',function:'Directeur',consent:true,documentHash:preview.source!.documentHash};
   for(let i=0;i<5;i++)assert.equal((await call('sign',{proof})).status,422);
   assert.equal((await call('sign',{proof:{...proof,code}})).status,422);assert.equal((await sql`select attempts from cms_sponsor_signing_challenges where id=${challengeId}`)[0].attempts,5);
   assert.equal((await sql`select id from cms_sponsor_signatures where agreement_id=${delivery.agreementId}`).length,0);
  });
  await t.test('fresh OTP plus explicit consent signs exactly once under concurrent requests, without portal login',async()=>{
   await sql`delete from cms_rate_limits where key=${'sponsor:link-code:'+linkId}`;
   const response=await call('code');assert.equal(response.status,200);const {challengeId}=await response.json(),code=/Je code: (\d{8})/.exec(mail.at(-1)!.body.text)?.[1];assert.ok(code);
   const proof={challengeId,code,name:'Fictieve directeur',function:'Directeur',consent:true,documentHash:preview.source!.documentHash};
   assert.equal((await call('sign',{proof:{...proof,consent:false}})).status,422);
   assert.equal((await call('sign',{proof:{...proof,documentHash:'0'.repeat(64)}})).status,410);
   const responses=await Promise.all([call('sign',{proof}),call('sign',{proof})]);assert.equal(responses.filter(row=>row.status===200).length,1);assert.ok(responses.some(row=>[409,422].includes(row.status)));
   const [agreement]=await sql`select data from cms_sponsor_records where id=${delivery.agreementId}`,proofs=await sql`select * from cms_sponsor_signatures where agreement_id=${delivery.agreementId}`;assert.equal(agreement.data.status,'awaiting-club-signature');assert.equal(proofs.length,1);assert.equal(proofs[0].user_id,null);assert.equal(proofs[0].signing_link_id,linkId);assert.equal(proofs[0].proof.userId,'sponsor-email-link:'+linkId);assert.equal(proofs[0].proof.email,recipient);assert.deepEqual(agreement.data.signatures,[proofs[0].proof]);
   assert.deepEqual(await sql`select (select count(*)::int from auth_user) as users,(select count(*)::int from cms_auth_email_sessions) as sessions,(select count(*)::int from cms_sponsor_memberships where sponsor_id=${companyId}) as memberships`,before);
   const context=await (await GET(request(cookie,'/api/sponsorship/signing'))).json();assert.equal(context.canSign,false);assert.equal(context.status,'awaiting-club-signature');assert.match(context.html,/Namens de sponsor: ondertekend/);assert.match(context.html,/Fictieve directeur/);assert.match(context.html,/Namens Duindorp SV: wacht op ondertekening/);
   await assert.rejects(requestSponsorAgreementDelivery(request(staff.cookie),{...input,operationId:crypto.randomUUID(),target:{agreementId:delivery.agreementId}}),/sponsorondertekening/);
  });
  await t.test('the club keeps its own authenticated OTP step; final PDF contains both real proofs',async()=>{
   await command('requestSponsorSigningCode',[delivery.agreementId,'club']);const code=/Je code: (\d{8})/.exec(mail.at(-1)!.body.text)?.[1];assert.ok(code);
   const current=await read(),challenge=current.state.sponsorship!.signingChallenges!.find(row=>row.agreementId===delivery.agreementId&&row.party==='club'&&row.status==='pending');assert.ok(challenge);
   await command('tryCountersignSponsorAgreement',[delivery.agreementId,{function:'Sponsorcommissie',consent:true,verificationCode:code,challengeId:challenge.id}]);
   const [agreement]=await sql`select data from cms_sponsor_records where id=${delivery.agreementId}`;assert.equal(agreement.data.status,'signed');assert.equal(agreement.data.signatures.length,2);assert.ok(agreement.data.signatures.every((row:any)=>row.verification==='email-otp'&&!row.demo));
   assert.equal((await GET(request(cookie,'/api/sponsorship/signing?pdf=1'))).status,409);
   await archiveSponsorAgreement(delivery.agreementId,staff.id);const [file]=await sql`select document_hash from cms_sponsor_files where agreement_id=${delivery.agreementId} and kind='agreement-final'`;assert.equal(file.document_hash,preview.source!.documentHash);
   const pdf=await sponsorAgreementDownload(request(staff.cookie,'/api/sponsorship/agreements/'+delivery.agreementId+'/pdf'),delivery.agreementId);assert.equal(pdf.status,200);const staffPdf=Buffer.from(await pdf.arrayBuffer());assert.equal(staffPdf.subarray(0,5).toString(),'%PDF-');
   const publicPdf=await GET(request(cookie,'/api/sponsorship/signing?pdf=1'));assert.equal(publicPdf.status,200);assert.deepEqual(Buffer.from(await publicPdf.arrayBuffer()),staffPdf);
   const finalContext=await (await GET(request(cookie,'/api/sponsorship/signing'))).json();assert.equal(finalContext.status,'signed');assert.match(finalContext.html,/Namens de sponsor: ondertekend/);assert.match(finalContext.html,/Namens Duindorp SV: ondertekend/);
   await sql`update cms_sponsor_signing_links set revoked_at=now() where id=${linkId}`;assert.equal((await GET(request(cookie,'/api/sponsorship/signing'))).status,410);
  });
 }finally{globalThis.fetch=originalFetch;await sql`update cms_jobs set status='done',lease_owner=null,lease_until=null where (payload->>'deliveryId'=${delivery.id}) or (kind='sponsor-final-pdf' and payload->>'agreementId'=${delivery.agreementId})`;}
});
