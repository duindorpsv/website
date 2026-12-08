import assert from 'node:assert/strict';
import {test} from 'node:test';
import {getSponsorTaskExecutionStatus,isSponsorTaskConfirmed,isSponsorAgreementPaid,selectSponsorWeeklyOverview} from '../../lib/cms/sponsor-action-overview';
import type {Sponsor,SponsorAgreement,SponsorInvoice,SponsorProposal,SponsorTask,SponsorshipState} from '../../lib/cms/sponsorship-types';
import type {CmsState} from '../../lib/cms/types';

function fixture(){
 const sponsor={id:'sponsor',name:'Fictieve sponsor',ownerId:'owner',stage:'active'} as Sponsor;
 const agreement={id:'agreement',sponsorId:sponsor.id,proposalId:'source-proposal',number:'OV-001',status:'signed',documentHash:'signed-hash',snapshot:{name:'Sponsorovereenkomst',startDate:'2026-12-01'}} as SponsorAgreement;
 const task={id:'task',sponsorId:sponsor.id,agreementId:agreement.id,ownerId:'owner',title:'Logo plaatsen',dueDate:'2026-12-10',status:'open'} as SponsorTask;
 const invoice={id:'invoice',sponsorId:sponsor.id,agreementId:agreement.id,number:'FA-001',status:'paid',dueDate:'2026-12-08',totalCents:137500} as SponsorInvoice;
 const data={sponsors:[sponsor],agreements:[agreement],tasks:[task],invoices:[invoice],proposals:[]} as unknown as SponsorshipState;
 const state={sponsorship:data} as CmsState;
 return {sponsor,agreement,task,invoice,data,state};
}
const proposal=(id:string,patch:Partial<SponsorProposal>={}):SponsorProposal=>({id,sponsorId:'sponsor',name:'Voorstel '+id,status:'draft',startDate:'2027-01-01',...patch}) as SponsorProposal;

test('execution waits for payment of the task agreement and distinguishes unsigned concepts',()=>{
 const {data,task,agreement,invoice}=fixture();
 assert.equal(getSponsorTaskExecutionStatus(data,task),'ready');
 for(const invoices of [[],[{...invoice,status:'open'}],[invoice,{...invoice,id:'second',status:'open'}],[{...invoice,agreementId:'other'}],[{...invoice,status:'cancelled'}]]){
  data.invoices=invoices as SponsorInvoice[];
  assert.equal(getSponsorTaskExecutionStatus(data,task),'awaiting-payment');
 }
 data.invoices=[{...invoice,status:'open',payment:{status:'paid'}} as SponsorInvoice];
 assert.equal(getSponsorTaskExecutionStatus(data,task),'awaiting-payment','An attempt does not settle the invoice ledger');
 data.invoices=[invoice];
 for(const status of ['awaiting-signature','awaiting-club-signature','cancelled'] as const){
  data.agreements=[{...agreement,status}];assert.equal(getSponsorTaskExecutionStatus(data,task),'concept');
 }
 data.agreements=[agreement];
 assert.equal(getSponsorTaskExecutionStatus(data,{...task,agreementId:'missing'}),'concept');
 assert.equal(getSponsorTaskExecutionStatus(data,{...task,sponsorId:'another'}),'concept');
});

test('a payment on one agreement never unlocks another agreement or another sponsor',()=>{
 const {data,state,task,agreement,invoice,sponsor}=fixture();
 data.sponsors.push({...sponsor,id:'unpaid-sponsor',name:'Onbetaalde sponsor'});
 data.agreements.push({...agreement,id:'same-sponsor-unpaid'},{...agreement,id:'other-sponsor-unpaid',sponsorId:'unpaid-sponsor'});
 data.tasks.push({...task,id:'same-sponsor-task',agreementId:'same-sponsor-unpaid'},{...task,id:'other-sponsor-task',agreementId:'other-sponsor-unpaid',sponsorId:'unpaid-sponsor'});
 data.invoices.push({...invoice,id:'same-sponsor-invoice',agreementId:'same-sponsor-unpaid',status:'open'},{...invoice,id:'other-sponsor-invoice',agreementId:'other-sponsor-unpaid',sponsorId:'unpaid-sponsor',status:'open'});
 assert.deepEqual(data.tasks.map(row=>getSponsorTaskExecutionStatus(data,row)),['ready','awaiting-payment','awaiting-payment']);
 assert.deepEqual(selectSponsorWeeklyOverview(state,'owner').actions.map(row=>row.taskId),['task']);
 data.invoices[1]={...data.invoices[1],status:'paid'};
 assert.deepEqual(data.tasks.map(row=>getSponsorTaskExecutionStatus(data,row)),['ready','ready','awaiting-payment']);
 assert.deepEqual(selectSponsorWeeklyOverview(state,'owner').actions.map(row=>row.taskId).sort(),['same-sponsor-task','task']);
});

test('task confirmation requires its own signed agreement and a present undeleted matching sponsor',()=>{
 const {data,task,agreement,sponsor}=fixture();
 assert.equal(isSponsorTaskConfirmed(data,task),true);
 for(const status of ['awaiting-signature','awaiting-club-signature','cancelled'] as const){data.agreements=[{...agreement,status}];assert.equal(isSponsorTaskConfirmed(data,task),false,status);}
 data.agreements=[agreement];
 assert.equal(isSponsorTaskConfirmed(data,{...task,agreementId:''}),false);
 assert.equal(isSponsorTaskConfirmed(data,{...task,sponsorId:'another'}),false);
 data.agreements=[{...agreement,sponsorId:'another'}];assert.equal(isSponsorTaskConfirmed(data,task),false);
 data.agreements=[agreement];data.sponsors=[];assert.equal(isSponsorTaskConfirmed(data,task),false);
 data.sponsors=[{...sponsor,deletedAt:'2026-12-01'} as Sponsor];assert.equal(isSponsorTaskConfirmed(data,task),false);
 data.sponsors=[{...sponsor,stage:'lead'}];assert.equal(isSponsorTaskConfirmed(data,task),true,'Marketing stage is not confirmation evidence');
});

test('agreement payment requires at least one matching active invoice and every installment paid',()=>{
 const {data,agreement,invoice,sponsor}=fixture();
 assert.equal(isSponsorAgreementPaid(data,agreement.id),true);
 for(const invoices of [[],[{...invoice,status:'cancelled'}],[{...invoice,agreementId:'different'}],[{...invoice,sponsorId:'different'}]]){
  data.invoices=invoices as SponsorInvoice[];assert.equal(isSponsorAgreementPaid(data,agreement.id),false);
 }
 data.invoices=[invoice,{...invoice,id:'second',status:'open',payment:{status:'paid'}} as SponsorInvoice];
 assert.equal(isSponsorAgreementPaid(data,agreement.id),false,'A paid provider attempt cannot settle an open invoice');
 data.invoices[1]={...data.invoices[1],status:'paid'};assert.equal(isSponsorAgreementPaid(data,agreement.id),true);
 data.invoices.push({...invoice,id:'cancelled',status:'cancelled'},{...invoice,id:'foreign',sponsorId:'different',status:'open'});
 assert.equal(isSponsorAgreementPaid(data,agreement.id),true,'Cancelled and foreign invoices are outside this agreement ledger');
 data.sponsors=[{...sponsor,deletedAt:'2026-12-01'} as Sponsor];assert.equal(isSponsorAgreementPaid(data,agreement.id),false);
 data.sponsors=[sponsor];data.agreements=[];assert.equal(isSponsorAgreementPaid(data,agreement.id),false);
});

test('weekly actions require explicit current task ownership, unfinished status, confirmation and full payment',()=>{
 const {data,state,task,invoice,agreement}=fixture();
 assert.deepEqual(selectSponsorWeeklyOverview(state,'owner').actions.map(action=>action.taskId),['task']);
 assert.equal(selectSponsorWeeklyOverview(state,'other').actions.length,0);
 for(const change of [{ownerId:''},{ownerId:'other'},{status:'done'},{agreementId:'missing'},{sponsorId:'other'}]){
  data.tasks=[{...task,...change} as SponsorTask];assert.equal(selectSponsorWeeklyOverview(state,'owner').actions.length,0);
 }
 data.tasks=[task];
 for(const invoices of [[],[{...invoice,status:'open'}],[invoice,{...invoice,id:'second',status:'open'}]]){
  data.invoices=invoices as SponsorInvoice[];assert.equal(selectSponsorWeeklyOverview(state,'owner').actions.length,0);
 }
 data.invoices=[invoice];data.agreements=[{...agreement,status:'awaiting-club-signature'}];assert.equal(selectSponsorWeeklyOverview(state,'owner').actions.length,0);
 data.agreements=[agreement];data.tasks=[{...task,ownerId:'other'}];assert.equal(selectSponsorWeeklyOverview(state,'owner').actions.length,0,'Company ownership never substitutes for the task owner');
});

test('pending proposals belong to the company owner and omit withdrawn, deleted, superseded and completed versions',()=>{
 const {data,state}=fixture();
 data.agreements=[];
 data.proposals=[proposal('draft'),proposal('sent',{status:'sent'}),proposal('accepted',{status:'accepted'}),proposal('deleted',{deletedAt:'2026-12-01'}),proposal('superseded',{supersededByProposalId:'successor'}),proposal('withdrawn-time',{withdrawnAt:'2026-12-01'}),proposal('withdrawn',{status:'withdrawn'}),proposal('declined',{status:'declined'}),proposal('converted',{status:'converted'}),proposal('foreign',{sponsorId:'other'})];
 assert.deepEqual(selectSponsorWeeklyOverview(state,'owner').pendingProposals.map(row=>row.referenceId),['accepted','draft','sent']);
 assert.equal(selectSponsorWeeklyOverview(state,'other').pendingProposals.length,0);
 data.sponsors=[{...data.sponsors[0],ownerId:'other'}];
 assert.equal(selectSponsorWeeklyOverview(state,'owner').pendingProposals.length,0,'Task ownership does not confer ownership of commercial proposals');
});

test('awaiting agreements replace their source proposal once and signing removes that pending document',()=>{
 const {data,state,agreement}=fixture();
 data.proposals=[proposal(agreement.proposalId,{status:'accepted'}),proposal('separate')];
 data.agreements=[{...agreement,status:'awaiting-signature'}];
 let rows=selectSponsorWeeklyOverview(state,'owner').pendingProposals;
 assert.equal(rows.length,2);assert.equal(rows.filter(row=>row.kind==='agreement').length,1);assert.equal(rows.some(row=>row.referenceId===agreement.proposalId),false);
 assert.deepEqual(rows.find(row=>row.kind==='agreement'),{referenceId:agreement.id,kind:'agreement',sponsorId:'sponsor',sponsorName:'Fictieve sponsor',title:'Sponsorovereenkomst',status:'awaiting-signature',dueDate:'2026-12-01'});
 data.agreements=[{...agreement,status:'awaiting-club-signature'}];assert.equal(selectSponsorWeeklyOverview(state,'owner').pendingProposals.filter(row=>row.kind==='agreement')[0].status,'awaiting-club-signature');
 data.agreements=[agreement];assert.deepEqual(selectSponsorWeeklyOverview(state,'owner').pendingProposals.map(row=>row.referenceId),['separate']);
 for(const patch of [{status:'cancelled' as const},{supersededByProposalId:'revision'},{cancelledAt:'2026-12-01'}]){
  data.agreements=[{...agreement,status:'awaiting-signature',...patch}];
  assert.equal(selectSponsorWeeklyOverview(state,'owner').pendingProposals.some(row=>row.kind==='agreement'),false);
 }
});

test('pending payments list only open matching invoices for signed agreements, one row per installment',()=>{
 const {data,state,invoice,agreement}=fixture();
 data.invoices=[{...invoice,status:'open'},{...invoice,id:'second',number:'FA-002',status:'open',dueDate:'2026-12-15',totalCents:75000},{...invoice,id:'paid'},{...invoice,id:'cancelled',status:'cancelled'},{...invoice,id:'foreign',sponsorId:'other',status:'open'}];
 const rows=selectSponsorWeeklyOverview(state,'owner').pendingPayments;
 assert.deepEqual(rows.map(row=>[row.referenceId,row.number,row.dueDate,row.amountCents]),[['invoice','FA-001','2026-12-08',137500],['second','FA-002','2026-12-15',75000]]);
 assert.ok(rows.every(row=>row.kind==='invoice'&&row.status==='open'&&row.agreementId===agreement.id));
 assert.equal(selectSponsorWeeklyOverview(state,'other').pendingPayments.length,0);
 for(const status of ['awaiting-signature','awaiting-club-signature','cancelled'] as const){data.agreements=[{...agreement,status}];assert.equal(selectSponsorWeeklyOverview(state,'owner').pendingPayments.length,0);}
});

test('explicit task owners see their agreement payment follow-up without taking commercial ownership',()=>{
 const {data,state,task,invoice}=fixture();
 data.sponsors=[{...data.sponsors[0],ownerId:'relationship-manager'}];data.invoices=[{...invoice,status:'open'}];
 data.tasks=[{...task,status:'done'}, {...task,id:'duplicate-assignment'}];
 assert.equal(selectSponsorWeeklyOverview(state,'owner').pendingPayments.length,1,'Multiple task assignments never duplicate a payment');
 assert.equal(selectSponsorWeeklyOverview(state,'relationship-manager').pendingPayments.length,1);
 data.tasks=[{...task,sponsorId:'foreign'}];assert.equal(selectSponsorWeeklyOverview(state,'owner').pendingPayments.length,0,'A cross-company task does not grant invoice follow-up');
 data.tasks=[{...task,agreementId:'missing'}];assert.equal(selectSponsorWeeklyOverview(state,'owner').pendingPayments.length,0);
});

test('signed agreements with no active matching invoices remain visibly unbilled without an invented amount',()=>{
 const {data,state,agreement,invoice}=fixture();
 for(const invoices of [[],[{...invoice,status:'cancelled'}],[{...invoice,sponsorId:'foreign'}]]){
  data.invoices=invoices as SponsorInvoice[];
  const rows=selectSponsorWeeklyOverview(state,'owner').pendingPayments;
  assert.deepEqual(rows,[{referenceId:agreement.id,kind:'unbilled',sponsorId:'sponsor',sponsorName:'Fictieve sponsor',agreementId:agreement.id,number:'OV-001',title:'Nog te factureren',dueDate:'2026-12-01',status:'unbilled'}]);
 }
 data.invoices=[invoice];assert.equal(selectSponsorWeeklyOverview(state,'owner').pendingPayments.length,0);
});

test('overview is deterministic, leaves input untouched and returns empty blocks without a user or sponsor state',()=>{
 const {data,state,task,invoice}=fixture();
 data.tasks=[{...task,id:'later',dueDate:''},{...task,id:'z'},{...task,id:'a'},{...task,id:'early',dueDate:'2026-12-01'}];
 data.proposals=[proposal('z'),proposal('a')];data.invoices=[invoice];
 const before=JSON.stringify(state),expected=selectSponsorWeeklyOverview(state,'owner');
 assert.deepEqual(expected.actions.map(action=>action.taskId),['early','a','z','later']);
 assert.equal(JSON.stringify(state),before);
 data.tasks.reverse();data.proposals.reverse();
 assert.deepEqual(selectSponsorWeeklyOverview(state,'owner'),expected);
 assert.deepEqual(selectSponsorWeeklyOverview(state,''),{actions:[],pendingProposals:[],pendingPayments:[]});
 assert.deepEqual(selectSponsorWeeklyOverview({} as CmsState,'owner'),{actions:[],pendingProposals:[],pendingPayments:[]});
 data.sponsors=[{...data.sponsors[0],deletedAt:'2026-12-01'} as Sponsor];
 assert.deepEqual(selectSponsorWeeklyOverview(state,'owner'),{actions:[],pendingProposals:[],pendingPayments:[]});
});
