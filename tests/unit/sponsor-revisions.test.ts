import test from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../../lib/cms/sponsorship';
import {captureDomainCommands,domainCommandVersionKey} from '../../lib/cms/domain-commands';
import {sponsorshipEntitySchemas,sponsorshipSchema} from '../../lib/cms/sponsorship-schema';
import {commandArgs} from '../../lib/server/sponsor-command-input';
import {getSponsorAgreementDeliverySource,recordSponsorAgreementDelivery} from '../../lib/cms/sponsor-agreement-delivery';
import {committee,signer,sponsorV72Fixture} from '../helpers/sponsor-v72-fixture';

function sent(status:'sent'|'accepted'='sent'){
 const state=sponsorV72Fixture(),proposal=model.createSponsorProposal(state,committee,'sponsor-dg','package-clubvriend');
 proposal.lines[0]={...proposal.lines[0],addition:'Bestaande persoonlijke afspraak',setupCostCents:1250,lineDiscountCents:350,lineDiscountLabel:'Vaste itemkorting',periodLabel:'Het hele seizoen'};
 proposal.discountCents=125;model.sendSponsorProposal(state,committee,proposal.id);
 if(status==='accepted')model.acceptSponsorProposal(state,signer,proposal.id);
 return {state,proposal};
}
function unsigned(){const {state,proposal}=sent(),agreement=model.createSponsorAgreement(state,committee,proposal.id);return {state,proposal,agreement};}

test('sent and accepted proposals revise into an independent draft from the frozen offer, without silently repricing it',()=>{
 for(const status of ['sent','accepted'] as const){
  const {state,proposal}=sent(status),data=state.sponsorship!,snapshot=structuredClone(proposal.snapshot!),bytes=JSON.stringify(proposal.snapshot),createdAt=proposal.createdAt;
  data.items[0].name='Latere catalogusnaam';data.items[0].priceCents=99999;
  const revision=model.reviseSponsorProposal(state,committee,proposal.id);
  assert.notEqual(revision.id,proposal.id);assert.equal(revision.sponsorId,proposal.sponsorId);assert.equal(revision.status,'draft');assert.equal(revision.snapshot,undefined);assert.equal(revision.reservedUntil,'');
  assert.equal(revision.sourceProposalId,proposal.id);assert.equal(revision.revisionNumber,2);assert.equal(proposal.supersededByProposalId,revision.id);
  assert.equal(proposal.status,'withdrawn');assert.equal(proposal.reservedUntil,'');assert.equal(proposal.createdAt,createdAt);assert.equal(JSON.stringify(proposal.snapshot),bytes);
  for(const field of ['name','season','startDate','endDate','paymentTerms','terms','discountCents'] as const)assert.deepEqual(revision[field],snapshot[field],field);
  assert.deepEqual(revision.lines,snapshot.lines);assert.equal(model.calculateSponsorProposalTotals(revision).totalCents,model.calculateSponsorProposalTotals(snapshot).totalCents);
  const beforeForgedSave=JSON.stringify(state);assert.throws(()=>model.saveSponsorProposal(state,committee,{...revision,name:'Herziene afspraak',revisionNumber:99,sourceProposalId:'vervalste-bron'}));assert.equal(JSON.stringify(state),beforeForgedSave);
  const saved=model.saveSponsorProposal(state,committee,{...revision,name:'Herziene afspraak'});assert.equal(saved.revisionNumber,2);assert.equal(saved.sourceProposalId,proposal.id);
  saved.lines[0].addition='Gewijzigd';assert.equal(proposal.snapshot!.lines[0].addition,'Bestaande persoonlijke afspraak');
  assert.equal(sponsorshipSchema.safeParse(state.sponsorship).success,true);
  assert.throws(()=>model.acceptSponsorProposal(state,signer,proposal.id),/niet meer/);
  const before=JSON.stringify(state);assert.throws(()=>model.reviseSponsorProposal(state,committee,proposal.id));assert.equal(JSON.stringify(state),before,'A source cannot branch into another simultaneous revision');
 }
});

test('an unsigned agreement revision releases the old reservation and preserves all historical document bytes',()=>{
 const {state,proposal,agreement}=unsigned(),data=state.sponsorship!,bytes=model.sponsorSnapshotBytes(agreement),hash=agreement.documentHash;
 const delivery=recordSponsorAgreementDelivery(state,committee,{agreementId:agreement.id},{recipient:'sponsor@example.invalid',subject:'Eerste versie',message:'Bewaar dit bericht.',expectedHash:hash});
 const deliveryBefore=JSON.stringify(delivery);assert.equal(model.sponsorItemAvailability(state,'item-board-1',proposal.startDate,proposal.endDate).reserved,1);
 const revision=model.reviseSponsorAgreement(state,committee,agreement.id);
 assert.equal(agreement.status,'cancelled');assert.equal(agreement.supersededByProposalId,revision.id);assert.equal(revision.sourceAgreementId,agreement.id);assert.equal(revision.sourceProposalId,proposal.id);assert.equal(revision.documentKind,'agreement');assert.equal(revision.revisionNumber,2);
 assert.equal(model.sponsorItemAvailability(state,'item-board-1',proposal.startDate,proposal.endDate).reserved,0);assert.equal(model.sponsorSnapshotBytes(agreement),bytes);assert.equal(agreement.documentHash,hash);assert.deepEqual(agreement.signatures,[]);
 assert.equal(JSON.stringify(data.agreementDeliveries!.find(row=>row.id===delivery.id)),deliveryBefore);
 const history=getSponsorAgreementDeliverySource(state,committee,{deliveryId:delivery.id});assert.equal(history.snapshotBytes,bytes);assert.equal(history.documentHash,hash);
 assert.throws(()=>getSponsorAgreementDeliverySource(state,committee,{agreementId:agreement.id}),/sponsorondertekening/);
 model.saveSponsorProposal(state,committee,{...revision,lines:revision.lines.map((line,index)=>({...line,addition:index===0?'De sponsor wil deze aangepaste uitvoering':line.addition}))});
 const replacement=model.createSponsorAgreementFromDraft(state,committee,revision.id);
 assert.notEqual(replacement.id,agreement.id);assert.notEqual(replacement.number,agreement.number);assert.equal(replacement.version,2);assert.notEqual(replacement.documentHash,hash);assert.equal(replacement.snapshot.lines[0].addition,'De sponsor wil deze aangepaste uitvoering');
 assert.equal(model.sponsorItemAvailability(state,'item-board-1',proposal.startDate,proposal.endDate).reserved,1);assert.equal(model.sponsorSnapshotBytes(agreement),bytes);
 assert.equal(sponsorshipSchema.safeParse(data).success,true);
});

test('withdrawal keeps frozen offers readable but prevents acceptance, conversion and repeated mutation',()=>{
 for(const status of ['sent','accepted'] as const){
  const {state,proposal}=sent(status),bytes=JSON.stringify(proposal.snapshot),count=state.sponsorship!.proposals.length;
  model.withdrawSponsorProposal(state,committee,proposal.id);assert.equal(proposal.status,'withdrawn');assert.equal(proposal.reservedUntil,'');assert.equal(proposal.deletedAt,undefined);assert.equal(JSON.stringify(proposal.snapshot),bytes);assert.equal(state.sponsorship!.proposals.length,count);
  assert.equal(model.sponsorItemAvailability(state,'item-board-1',proposal.startDate,proposal.endDate).reserved,0);
  const before=JSON.stringify(state);for(const action of [()=>model.acceptSponsorProposal(state,signer,proposal.id),()=>model.createSponsorAgreement(state,committee,proposal.id),()=>model.sendSponsorDocumentEmail(state,committee,proposal.id,'proposal')])assert.throws(action);
  try{model.withdrawSponsorProposal(state,committee,proposal.id);}catch{/* An already withdrawn document may reject another intent or remain unchanged. */}
  assert.equal(JSON.stringify(state),before);assert.equal(sponsorshipEntitySchemas.proposals.safeParse([proposal]).success,true);
 }
});

test('cancellation creates no replacement until staff explicitly starts a later revision',()=>{
 const {state,agreement}=unsigned(),count=state.sponsorship!.proposals.length,bytes=model.sponsorSnapshotBytes(agreement);
 model.cancelSponsorAgreement(state,committee,agreement.id);assert.equal(agreement.status,'cancelled');assert.equal(state.sponsorship!.proposals.length,count);assert.equal(model.sponsorSnapshotBytes(agreement),bytes);
 const before=JSON.stringify(state);try{model.cancelSponsorAgreement(state,committee,agreement.id);}catch{/* Already terminal; either rejection or a no-op must preserve evidence. */}assert.equal(JSON.stringify(state),before);
 const revision=model.reviseSponsorAgreement(state,committee,agreement.id);assert.equal(revision.sourceAgreementId,agreement.id);assert.equal(revision.status,'draft');assert.equal(state.sponsorship!.proposals.length,count+1);assert.equal(model.sponsorSnapshotBytes(agreement),bytes);
});

test('deleting an unused revision keeps its history and allows a later revision with a new increasing version',()=>{
 for(const kind of ['proposal','agreement'] as const){
  const {state,proposal,agreement}=kind==='agreement'?unsigned():{...sent(),agreement:undefined},data=state.sponsorship!,source=kind==='agreement'?agreement!:proposal,id=source.id,bytes=kind==='agreement'?model.sponsorSnapshotBytes(agreement!):JSON.stringify(proposal.snapshot);
  const revise=()=>kind==='agreement'?model.reviseSponsorAgreement(state,committee,id):model.reviseSponsorProposal(state,committee,id),first=revise();assert.equal(first.revisionNumber,2);
  assert.equal(domainCommandVersionKey('deleteSponsorDraft',[first.id]),'record:'+first.id,'Deleting a revision must check the same stored record version as editing it');
  model.deleteSponsorDraft(state,committee,first.id);assert.equal(source.supersededByProposalId,undefined);assert.equal(source.status,kind==='agreement'?'cancelled':'withdrawn');assert.ok(data.proposals.find(row=>row.id===first.id)?.deletedAt);
  const second=revise();assert.notEqual(second.id,first.id);assert.equal(second.revisionNumber,3);assert.equal(source.supersededByProposalId,second.id);assert.equal(second.sourceProposalId,proposal.id);assert.equal(second.sourceAgreementId,agreement?.id);
  assert.equal(kind==='agreement'?model.sponsorSnapshotBytes(agreement!):JSON.stringify(proposal.snapshot),bytes);assert.ok(data.proposals.find(row=>row.id===first.id)?.deletedAt,'The deleted revision is retained rather than erased or reused');
 }
});

test('deleting a stale revision must not clear a source pointer that belongs to another draft',()=>{
 for(const kind of ['proposal','agreement'] as const){
  const {state,proposal,agreement}=kind==='agreement'?unsigned():{...sent(),agreement:undefined},source=kind==='agreement'?agreement!:proposal;
  const first=kind==='agreement'?model.reviseSponsorAgreement(state,committee,source.id):model.reviseSponsorProposal(state,committee,source.id),other=model.createSponsorProposal(state,committee,source.sponsorId,'package-clubvriend');
  source.supersededByProposalId=other.id;model.deleteSponsorDraft(state,committee,first.id);assert.equal(source.supersededByProposalId,other.id);assert.equal(state.sponsorship!.proposals.find(row=>row.id===other.id)?.deletedAt,undefined);
 }
});

test('a sponsor signature or a later agreement state blocks revision and cancellation without modifying history',()=>{
 for(const status of ['awaiting-signature','awaiting-club-signature','signed'] as const){
  for(const action of ['reviseSponsorAgreement','cancelSponsorAgreement'] as const){
   const {state,agreement}=unsigned();agreement.status=status;
   if(status!=='signed')agreement.signatures.push({id:'existing-proof',userId:signer,name:'Bestaande ondertekenaar',function:'Directeur',at:new Date().toISOString(),ipAddress:'',verification:'email-otp',documentHash:agreement.documentHash,consent:true,demo:false,party:'sponsor',email:'sponsor@example.invalid',verifiedAt:new Date().toISOString(),challengeId:'existing-otp'});
   const before=JSON.stringify(state);assert.throws(()=>model[action](state,committee,agreement.id));assert.equal(JSON.stringify(state),before,action+' '+status);
  }
 }
});

test('dependent invoices or execution tasks block unsigned document retirement and preserve the entire dossier',()=>{
 for(const dependent of ['invoice','task'] as const){
  for(const action of ['reviseSponsorAgreement','cancelSponsorAgreement'] as const){
   const {state,agreement}=unsigned(),data=state.sponsorship!,at=new Date().toISOString();
   if(dependent==='invoice')data.invoices.push({id:'dependent-invoice',sponsorId:agreement.sponsorId,agreementId:agreement.id,number:'DSV-S-2026-DEPENDENT',issueDate:'2026-12-02',dueDate:'2026-12-31',status:'open',lines:structuredClone(agreement.snapshot.lines),discountCents:agreement.snapshot.discountCents,totalCents:model.calculateSponsorProposalTotals(agreement.snapshot).totalCents,paidAt:'',paymentMethod:'none',createdAt:at});
   else data.tasks.push({id:'dependent-task',sponsorId:agreement.sponsorId,agreementId:agreement.id,title:'Bestaande uitvoeringsafspraak',kind:'board',status:'open',ownerId:committee,dueDate:'2026-12-31',note:'',proofUrl:'',visibleToSponsor:true,createdAt:at,completedAt:''});
   const before=JSON.stringify(state);assert.throws(()=>model[action](state,committee,agreement.id),/facturen|uitvoeringsafspraken/);assert.equal(JSON.stringify(state),before);
  }
 }
});

test('drafts require the existing editor and a converted offer revises only its linked unsigned agreement',()=>{
 for(const action of ['reviseSponsorProposal','withdrawSponsorProposal'] as const){
  const state=sponsorV72Fixture(),draft=model.createSponsorProposal(state,committee,'sponsor-dg','package-clubvriend'),before=JSON.stringify(state);
  assert.throws(()=>model[action](state,committee,draft.id));assert.equal(JSON.stringify(state),before);
  const converted=unsigned();
  if(action==='reviseSponsorProposal'){const revision=model.reviseSponsorProposal(converted.state,committee,converted.proposal.id);assert.equal(revision.sourceAgreementId,converted.agreement.id);assert.equal(converted.agreement.status,'cancelled');}
  else{const convertedBefore=JSON.stringify(converted.state);assert.throws(()=>model.withdrawSponsorProposal(converted.state,committee,converted.proposal.id));assert.equal(JSON.stringify(converted.state),convertedBefore);}
 }
 for(const action of ['reviseSponsorProposal','withdrawSponsorProposal','reviseSponsorAgreement','cancelSponsorAgreement'] as const){
  const {state,proposal,agreement}=unsigned(),before=JSON.stringify(state);
  assert.throws(()=>model[action](state,signer,action.endsWith('Proposal')?proposal.id:agreement.id),/sponsorbeheerrechten/);assert.equal(JSON.stringify(state),before);
 }
});

test('revision commands record one replayable intent with the exact source version and accept no arbitrary metadata',()=>{
 for(const action of ['reviseSponsorProposal','withdrawSponsorProposal','reviseSponsorAgreement','cancelSponsorAgreement'] as const){
  const {state,proposal,agreement}=action.endsWith('Proposal')?{...sent(),agreement:undefined}:unsigned(),id=action.endsWith('Proposal')?proposal.id:agreement!.id;
  const captured=captureDomainCommands(crypto.randomUUID(),()=>model[action](state,committee,id));
  assert.equal(captured.commands.length,1);assert.equal(captured.commands[0].name,action);assert.deepEqual(captured.commands[0].args,[id]);assert.equal(domainCommandVersionKey(action,[id]),'record:'+id);
  assert.deepEqual(commandArgs[action].parse([id]),[id]);for(const args of [[],[''],[id,{revisionNumber:999}],[null],['/another-company']])assert.equal(commandArgs[action].safeParse(args).success,false);
 }
});
