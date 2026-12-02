import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {createHash} from 'node:crypto';
import {sqlClient,closeDb} from '../../db';
import {getAuth} from '../../lib/server/auth';
import {workspaceCommands} from '../../lib/server/sponsor-commands';
import {workspaceRead} from '../../lib/server/sponsor-workspace';
import {readSponsorAgreementComposer,requestSponsorAgreementDelivery,deliverSponsorAgreementDelivery,sponsorAgreementComposerPdf} from '../../lib/server/sponsor-agreement-composer';
import {deliverSponsorDocumentMail} from '../../lib/server/sponsor-document-mail';
import {requestSponsorLinkCode,signSponsorViaLink,sponsorSigningContext,sponsorSigningPdf} from '../../lib/server/sponsor-signing-links';
import {createDefaultSponsorContractTemplate,getSponsorBusinessDetails,sponsorItemAvailability} from '../../lib/cms/sponsorship';
import type {Sponsor} from '../../lib/cms/sponsorship-types';
import {assertLocalSupabaseTests,authCookies,loginEmail} from '../helpers/supabase-auth';

assertLocalSupabaseTests();const sql=sqlClient();after(closeDb);
const base=process.env.APP_BASE_URL!,agent='sponsor-revisions-'+crypto.randomUUID(),hash=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex');
function request(cookie='',path='/api/cms/sponsor-workspace?mode=sponsorship',body?:unknown){return new Request(new URL(path,base),{method:body?'POST':'GET',headers:{cookie,origin:new URL(base).origin,'Content-Type':'application/json','user-agent':agent},...(body?{body:JSON.stringify(body)}:{})});}
async function fixture(role:string){const email='revision-'+crypto.randomUUID()+'@example.invalid',{user}=await getAuth().api.createUser({body:{email,name:'Fictieve herzieningscontrole',password:crypto.randomUUID()+crypto.randomUUID()}});await sql`insert into cms_memberships(user_id,role_id) values (${user.id},${role})`;return {...user,cookie:authCookies(await loginEmail(email))};}

test('sent sponsorship revisions preserve evidence, revoke obsolete signing authority and serialize with signatures',{timeout:120000},async t=>{
 const staff=await fixture('sponsorcommissie'),signer=await fixture('sponsor'),companyId=crypto.randomUUID(),itemId=crypto.randomUUID(),templateId=crypto.randomUUID();
 const read=(cookie=staff.cookie,portal=false)=>workspaceRead(request(cookie,'/api/cms/sponsor-workspace?mode='+(portal?'portal':'sponsorship')+'&companyId='+(portal?companyId:'')),portal);
 const envelope=(versions:Record<string,number>,name:string,args:unknown[],portal=false)=>({operationId:crypto.randomUUID(),mode:portal?'portal':'sponsorship',companyId:portal?companyId:'',versions,commands:[{name,args,offset:0}]});
 const execute=(body:ReturnType<typeof envelope>,cookie=staff.cookie,portal=false)=>workspaceCommands(request(cookie,'/api/cms/sponsor-commands',body),body,portal);
 async function command(name:string,args:unknown[]){return execute(envelope((await read()).versions,name,args));}
 const at=new Date().toISOString(),company:Sponsor={id:companyId,name:'Fictieve herziening BV',companyNumber:'12345678',vatNumber:'',address:'Fictiefstraat 1',postalCode:'1234 AB',city:'Den Haag',email:signer.email,phone:'',website:'',description:'',logoUrl:'',ownerId:staff.id,stage:'lead',notes:'',publicProfile:{name:'Fictief',description:'',website:'',logoUrl:''},publicEnabled:false,publicFrom:'',publicUntil:'',createdAt:at,updatedAt:at,demo:false};
 await command('saveSponsor',[company]);await command('saveSponsorBusinessDetails',[companyId,{...getSponsorBusinessDetails(company),contactName:'Fictieve directeur',contactFunction:'Directeur'},true]);
 await sql`insert into cms_sponsor_memberships(id,sponsor_id,user_id,roles) values (${crypto.randomUUID()},${companyId},${signer.id},${['signer']})`;
 await command('saveSponsorItem',[{id:itemId,name:'Fictief laatste reclamebord',description:'Eigen geïsoleerde testvoorraad',kind:'board',priceCents:10000,taxRate:'21',capacity:1,period:'season',active:true}]);
 await command('saveSponsorContractTemplate',[{...createDefaultSponsorContractTemplate(),id:templateId,name:'Fictieve herzieningstemplate'}]);
 async function draft(kind:'proposal'|'agreement'='agreement'){
  const before=new Set((await read()).state.sponsorship!.proposals.map(row=>row.id));await command('createSponsorProposal',[companyId,'',kind]);
  const proposal=(await read()).state.sponsorship!.proposals.find(row=>!before.has(row.id))!;assert.ok(proposal);
  await command('saveSponsorProposal',[{...proposal,templateId,name:'Fictieve DES afspraak',startDate:'2060-08-01',endDate:'2061-07-31',season:'2060–2061',lines:[{id:crypto.randomUUID(),itemId,name:'Fictief laatste reclamebord',description:'Historische afspraak',quantity:1,unitPriceCents:10000,taxRate:'21',addition:'Bestaande uitvoering',setupCostCents:500,lineDiscountCents:250}],discountCents:100}]);
  return (await read()).state.sponsorship!.proposals.find(row=>row.id===proposal.id)!;
 }
 const composerPath=(target:Record<string,string>)=>'/api/sponsorship/agreement-composer?'+new URLSearchParams(target);
 async function queue(target:Record<string,string>,subject='Fictieve herziene overeenkomst '+crypto.randomUUID()){
  const preview=await readSponsorAgreementComposer(request(staff.cookie,composerPath(target)));assert.ok(preview.source);
  const body={action:'create',operationId:crypto.randomUUID(),target,expectedHash:preview.source.documentHash,recipient:signer.email,subject,message:'Fictieve persoonlijke begeleiding bij deze versie.'};
  const delivery=await requestSponsorAgreementDelivery(request(staff.cookie),body);await sql`update cms_jobs set run_at='2200-01-01' where kind='sponsor-agreement-delivery-mail' and payload->>'deliveryId'=${delivery.id}`;
  return {...delivery,body};
 }
 const originalFetch=globalThis.fetch,mails:{subject:string;text:string}[]=[];
 globalThis.fetch=async(url,options)=>{if(String(url).startsWith(process.env.TEST_MAIL_API_URL!)&&options?.method==='POST')mails.push(JSON.parse(String(options.body)));return originalFetch(url,options);};
 const tokenForSubject=(subject:string)=>{const mail=mails.find(row=>row.subject===subject),token=/\/sponsorovereenkomst\/ondertekenen#code=([a-f0-9-]{36}\.[a-f0-9]{64})/.exec(mail?.text||'')?.[1];assert.ok(token);return token;};
 let revisionRequest:ReturnType<typeof envelope>,revisionId='',replacementId='',replacementVersion=2;
 try{
  await t.test('proposal-only withdrawal cancels obsolete legacy mail and preserves the exact frozen offer',async()=>{
   const proposal=await draft('proposal');await command('sendSponsorProposal',[proposal.id]);
   const [before]=await sql`select snapshot_bytes from cms_sponsor_records where id=${proposal.id}`,deliveries=await sql`select id from cms_sponsor_deliveries where reference_id=${proposal.id}`;assert.ok(deliveries.length);
   await sql`update cms_jobs set run_at='2200-01-01' where kind='sponsor-document-mail' and payload->>'deliveryId' in (select id from cms_sponsor_deliveries where reference_id=${proposal.id})`;
   await command('withdrawSponsorProposal',[proposal.id]);const [after]=await sql`select data,snapshot_bytes from cms_sponsor_records where id=${proposal.id}`;assert.equal(after.data.status,'withdrawn');assert.equal(after.snapshot_bytes,before.snapshot_bytes);
   assert.ok((await sql`select status from cms_sponsor_deliveries where reference_id=${proposal.id}`).every(row=>row.status==='cancelled'));
   const calls=mails.length;for(const row of deliveries)await deliverSponsorDocumentMail(row.id);assert.equal(mails.length,calls);
   const portal=await read(signer.cookie,true),body=envelope(portal.versions,'acceptSponsorProposal',[proposal.id],true);await assert.rejects(execute(body,signer.cookie,true));
   assert.equal(sponsorItemAvailability((await read()).state,itemId,proposal.startDate,proposal.endDate).reserved,0);
  });
  const first=await draft(),accepted=await queue({proposalId:first.id});await deliverSponsorAgreementDelivery(accepted.id);const oldToken=tokenForSubject(accepted.body.subject),oldAgreementId=accepted.agreementId;
  const oldPdf=hash(new Uint8Array(await (await sponsorAgreementComposerPdf(request(staff.cookie,'/api/sponsorship/agreement-composer/pdf?deliveryId='+accepted.id))).arrayBuffer()));
  const [acceptedBefore]=await sql`select * from cms_sponsor_agreement_deliveries where id=${accepted.id}`,[documentBefore]=await sql`select * from cms_sponsor_documents where agreement_id=${oldAgreementId}`;
  const queued=await queue({agreementId:oldAgreementId}),challenge=await requestSponsorLinkCode(oldToken),oldCode=/Je code: (\d{8})/.exec(mails.at(-1)!.text)?.[1];assert.ok(oldCode);
  await t.test('the revision atomically closes the old unsigned agreement, its pending codes and queued sends',async()=>{
   revisionRequest=envelope((await read()).versions,'reviseSponsorProposal',[first.id]);const response=await execute(revisionRequest);assert.equal(response.ok,true);
   assert.deepEqual(await execute(revisionRequest),response,'Replaying the same operation must not create another draft');
   const state=(await read()).state,old=state.sponsorship!.agreements.find(row=>row.id===oldAgreementId)!;assert.equal(old.status,'cancelled');assert.deepEqual(old.signatures,[]);revisionId=old.supersededByProposalId!;assert.ok(revisionId);
   const revision=state.sponsorship!.proposals.find(row=>row.id===revisionId)!;assert.equal(revision.status,'draft');assert.equal(revision.sourceAgreementId,oldAgreementId);assert.equal(revision.revisionNumber,2);assert.equal(revision.snapshot,undefined);
   assert.deepEqual(revision.lines,old.snapshot.lines);assert.equal(sponsorItemAvailability(state,itemId,first.startDate,first.endDate).reserved,0);
   assert.deepEqual((await sql`select * from cms_sponsor_documents where agreement_id=${oldAgreementId}`)[0],documentBefore);
   assert.deepEqual((await sql`select * from cms_sponsor_agreement_deliveries where id=${accepted.id}`)[0],acceptedBefore,'An accepted message remains immutable evidence');
   assert.equal((await sql`select status from cms_sponsor_agreement_deliveries where id=${queued.id}`)[0].status,'cancelled');
   assert.ok((await sql`select status from cms_jobs where kind='sponsor-agreement-delivery-mail' and payload->>'deliveryId'=${queued.id}`).every(row=>row.status==='cancelled'));
   assert.equal((await sql`select status from cms_sponsor_signing_challenges where id=${challenge.challengeId}`)[0].status,'revoked');assert.ok((await sql`select revoked_at from cms_sponsor_signing_links where agreement_id=${oldAgreementId}`).every(row=>row.revoked_at));
   const calls=mails.length;await deliverSponsorAgreementDelivery(queued.id);assert.equal(mails.length,calls,'An obsolete claimed job must never reach the provider');
  });
  await t.test('old capabilities stop working while the exact historical PDF remains available to staff',async()=>{
   for(const action of [()=>sponsorSigningContext(oldToken),()=>requestSponsorLinkCode(oldToken),()=>sponsorSigningPdf(oldToken),()=>signSponsorViaLink(request(),oldToken,{challengeId:challenge.challengeId,code:oldCode,name:'Fictieve directeur',function:'Directeur',consent:true,documentHash:acceptedBefore.document_hash})])await assert.rejects(action,(error:any)=>error.status===410);
   await assert.rejects(requestSponsorAgreementDelivery(request(staff.cookie),{...queued.body,operationId:crypto.randomUUID()}));
   const historical=await readSponsorAgreementComposer(request(staff.cookie,composerPath({deliveryId:accepted.id})));assert.equal(historical.source?.documentHash,acceptedBefore.document_hash);
   const pdf=await sponsorAgreementComposerPdf(request(staff.cookie,'/api/sponsorship/agreement-composer/pdf?deliveryId='+accepted.id));assert.equal(hash(new Uint8Array(await pdf.arrayBuffer())),oldPdf);
   await assert.rejects(sql`update cms_sponsor_documents set snapshot_bytes='{}' where agreement_id=${oldAgreementId}`,/onveranderlijk/);await assert.rejects(sql`delete from cms_sponsor_agreement_deliveries where id=${accepted.id}`,/onveranderlijk/);
  });
  await t.test('fresh privileges guard revisions, withdrawal and operation replays, including portal and scoped roles',async()=>{
   const rightsVersions=(await read()).versions,roles=[{actions:['read','update'],label:'without-create'},{actions:['read','create'],label:'without-update'},{actions:['read'],label:'reader'},{actions:['read','create','update'],label:'team-scoped',teamScoped:true}];
   for(const role of roles){
    const roleId='revision-'+role.label+'-'+crypto.randomUUID();await sql`insert into cms_roles(id,name,team_scoped) values (${roleId},'Fictieve beperkte herzieningsrol',${!!role.teamScoped})`;for(const action of role.actions)await sql`insert into cms_grants(role_id,module,action) values (${roleId},'sponsors',${action})`;
    await sql`update cms_memberships set role_id=${roleId} where user_id=${staff.id}`;
    try{
     await assert.rejects(execute(revisionRequest),(error:any)=>error.status===403);
     for(const name of ['withdrawSponsorProposal','cancelSponsorAgreement'])await assert.rejects(execute(envelope(rightsVersions,name,[name.endsWith('Proposal')?first.id:oldAgreementId])),(error:any)=>error.status===403);
    }
    finally{await sql`update cms_memberships set role_id='sponsorcommissie' where user_id=${staff.id}`;}
   }
   const portal=await read(signer.cookie,true);for(const name of ['reviseSponsorProposal','reviseSponsorAgreement','withdrawSponsorProposal','cancelSponsorAgreement'])await assert.rejects(execute(envelope(portal.versions,name,[name.endsWith('Proposal')?first.id:oldAgreementId],true),signer.cookie,true),(error:any)=>error.status===403);
  });
  await t.test('deleting an unused revision retains its audit history and allows another pencil action',async()=>{
   const deletedId=revisionId,stale=await read(),draft=stale.state.sponsorship!.proposals.find(row=>row.id===deletedId)!;
   await command('saveSponsorProposal',[{...draft,name:draft.name+' · tussentijds bijgewerkt'}]);
   const beforeStaleDelete=await sql`select id,data,version,snapshot_bytes from cms_sponsor_records where id in ${sql([deletedId,oldAgreementId])} order by id`,staleDelete=envelope(stale.versions,'deleteSponsorDraft',[deletedId]);
   await assert.rejects(execute(staleDelete),(error:any)=>error.status===409);
   assert.deepEqual(await sql`select id,data,version,snapshot_bytes from cms_sponsor_records where id in ${sql([deletedId,oldAgreementId])} order by id`,beforeStaleDelete,'A stale delete must preserve the newer draft, source pointer and immutable document history');
   assert.equal((await sql`select id from cms_audit where request_id=${staleDelete.operationId}`).length,0);
   await command('deleteSponsorDraft',[deletedId]);
   const [deleted]=await sql`select data from cms_sponsor_records where id=${deletedId}`,[source]=await sql`select data,snapshot_bytes from cms_sponsor_records where id=${oldAgreementId}`;
   assert.ok(deleted.data.deletedAt);assert.equal(source.data.status,'cancelled');assert.equal(source.data.supersededByProposalId,undefined);assert.equal(source.snapshot_bytes,documentBefore.snapshot_bytes);
   await command('reviseSponsorAgreement',[oldAgreementId]);const [revisedSource]=await sql`select data from cms_sponsor_records where id=${oldAgreementId}`;revisionId=revisedSource.data.supersededByProposalId;assert.ok(revisionId);assert.notEqual(revisionId,deletedId);
   const [next]=await sql`select data from cms_sponsor_records where id=${revisionId}`;assert.equal(next.data.status,'draft');assert.equal(next.data.revisionNumber,3);assert.equal(next.data.sourceAgreementId,oldAgreementId);replacementVersion=3;
   assert.equal((await sql`select data from cms_sponsor_records where id=${deletedId}`)[0].data.deletedAt,deleted.data.deletedAt);assert.deepEqual((await sql`select * from cms_sponsor_documents where agreement_id=${oldAgreementId}`)[0],documentBefore);
  });
  await t.test('editing and sending the revision creates a new signed-document identity and direct email link',async()=>{
   const current=await read(),revision=current.state.sponsorship!.proposals.find(row=>row.id===revisionId)!;
   await command('saveSponsorProposal',[{...revision,lines:revision.lines.map((line,index)=>({...line,...(index===0?{addition:'Gewijzigde uitvoering op verzoek van de sponsor',unitPriceCents:9500}:{})}))}]);
   const replacement=await queue({proposalId:revisionId});replacementId=replacement.agreementId;await deliverSponsorAgreementDelivery(replacement.id);
   const newToken=tokenForSubject(replacement.body.subject);assert.notEqual(newToken,oldToken);assert.equal((await sponsorSigningContext(newToken)).canSign,true);
   const state=(await read()).state,agreement=state.sponsorship!.agreements.find(row=>row.id===replacementId)!;assert.equal(agreement.version,replacementVersion);assert.notEqual(agreement.id,oldAgreementId);assert.notEqual(agreement.number,acceptedBefore.agreement_number);assert.notEqual(agreement.documentHash,acceptedBefore.document_hash);assert.deepEqual(agreement.signatures,[]);assert.equal(agreement.snapshot.lines[0].addition,'Gewijzigde uitvoering op verzoek van de sponsor');
   assert.equal(sponsorItemAvailability(state,itemId,first.startDate,first.endDate).reserved,1);
   await assert.rejects(execute(envelope(current.versions,'saveSponsorProposal',[{...revision,name:'Verouderde browserinvoer'}])),(error:any)=>error.status===409);assert.equal((await sql`select snapshot_bytes from cms_sponsor_records where id=${oldAgreementId}`)[0].snapshot_bytes,documentBefore.snapshot_bytes);
  });
  let raceDraftId='';
  await t.test('simultaneous revision clicks create exactly one draft and the stale writer gets a conflict',async()=>{
   const current=await read(),before=(await sql`select count(*)::int as n from cms_sponsor_records where sponsor_id=${companyId} and kind='proposals'`)[0].n;
   const results=await Promise.allSettled([execute(envelope(current.versions,'reviseSponsorAgreement',[replacementId])),execute(envelope(current.versions,'reviseSponsorAgreement',[replacementId]))]);
   assert.equal(results.filter(row=>row.status==='fulfilled').length,1);const rejected=results.find(row=>row.status==='rejected') as PromiseRejectedResult;assert.equal(rejected.reason.status,409);
   assert.equal((await sql`select count(*)::int as n from cms_sponsor_records where sponsor_id=${companyId} and kind='proposals'`)[0].n,before+1);
   const [source]=await sql`select data from cms_sponsor_records where id=${replacementId}`;raceDraftId=source.data.supersededByProposalId;assert.ok(raceDraftId);
  });
  await t.test('a valid sponsor signature racing a withdrawal has exactly one winning transition',async()=>{
   const race=await queue({proposalId:raceDraftId});await deliverSponsorAgreementDelivery(race.id);const token=tokenForSubject(race.body.subject),challenge=await requestSponsorLinkCode(token),code=/Je code: (\d{8})/.exec(mails.at(-1)!.text)?.[1];assert.ok(code);
   const current=await read(),agreement=current.state.sponsorship!.agreements.find(row=>row.id===race.agreementId)!,proof={challengeId:challenge.challengeId,code,name:'Fictieve directeur',function:'Directeur',consent:true,documentHash:agreement.documentHash};
   const results=await Promise.allSettled([execute(envelope(current.versions,'cancelSponsorAgreement',[race.agreementId])),signSponsorViaLink(request(),token,proof)]);assert.equal(results.filter(row=>row.status==='fulfilled').length,1);
   const [saved]=await sql`select data,snapshot_bytes from cms_sponsor_records where id=${race.agreementId}`,proofs=await sql`select id from cms_sponsor_signatures where agreement_id=${race.agreementId}`;
   assert.ok(['cancelled','awaiting-club-signature'].includes(saved.data.status));assert.equal(proofs.length,saved.data.status==='cancelled'?0:1);assert.equal(saved.data.signatures.length,proofs.length);assert.equal(saved.snapshot_bytes,JSON.stringify(agreement.snapshot));
   if(saved.data.status==='awaiting-club-signature')for(const name of ['reviseSponsorAgreement','cancelSponsorAgreement'])await assert.rejects(command(name,[race.agreementId]));
  });
 }finally{
  globalThis.fetch=originalFetch;
  await sql`update cms_jobs set status='done',lease_owner=null,lease_until=null where status in ('pending','processing') and ((kind='sponsor-agreement-delivery-mail' and payload->>'deliveryId' in (select id from cms_sponsor_agreement_deliveries where sponsor_id=${companyId})) or (kind='sponsor-document-mail' and payload->>'deliveryId' in (select id from cms_sponsor_deliveries where sponsor_id=${companyId})))`;
 }
});
