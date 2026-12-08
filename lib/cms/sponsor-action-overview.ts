import type {SponsorAgreement,SponsorInvoice,SponsorTask,SponsorshipState} from './sponsorship-types';
import type {CmsState} from './types';

export type SponsorWeeklyAction={taskId:string;sponsorId:string;agreementId:string;sponsorName:string;title:string;dueDate:string;status:'open'|'in-progress';agreementHash:string};
export type SponsorWeeklyPendingProposal={referenceId:string;kind:'proposal'|'agreement';sponsorId:string;sponsorName:string;title:string;status:'draft'|'sent'|'accepted'|'awaiting-signature'|'awaiting-club-signature';dueDate:string};
export type SponsorWeeklyPendingPayment={referenceId:string;kind:'invoice'|'unbilled';sponsorId:string;sponsorName:string;agreementId:string;number:string;title:string;dueDate:string;status:'open'|'unbilled';amountCents?:number};
export type SponsorWeeklyOverview={actions:SponsorWeeklyAction[];pendingProposals:SponsorWeeklyPendingProposal[];pendingPayments:SponsorWeeklyPendingPayment[]};

const notDeleted=(row:object)=>!(row as {deletedAt?:string}).deletedAt;
function overviewContext(data:SponsorshipState){
 const sponsors=new Map(data.sponsors.filter(notDeleted).map(sponsor=>[sponsor.id,sponsor]));
 const agreements=new Map(data.agreements.filter(notDeleted).map(agreement=>[agreement.id,agreement]));
 const invoices=new Map<string,SponsorInvoice[]>();
 for(const invoice of data.invoices){
  const agreement=agreements.get(invoice.agreementId);
  if(invoice.status==='cancelled'||!notDeleted(invoice)||!agreement||invoice.sponsorId!==agreement.sponsorId||!sponsors.has(agreement.sponsorId))continue;
  const rows=invoices.get(agreement.id)||[];rows.push(invoice);invoices.set(agreement.id,rows);
 }
 return {sponsors,agreements,invoices};
}
type OverviewContext=ReturnType<typeof overviewContext>;
function confirmedAgreement(context:OverviewContext,task:SponsorTask):SponsorAgreement|undefined{
 const agreement=context.agreements.get(task.agreementId);
 return notDeleted(task)&&agreement?.status==='signed'&&agreement.sponsorId===task.sponsorId&&context.sponsors.has(task.sponsorId)?agreement:undefined;
}
function agreementPaid(context:OverviewContext,agreementId:string){
 const invoices=context.invoices.get(agreementId)||[];
 return invoices.length>0&&invoices.every(invoice=>invoice.status==='paid');
}
export type SponsorTaskExecutionStatus='concept'|'awaiting-payment'|'ready';
function taskExecutionStatus(context:OverviewContext,task:SponsorTask):SponsorTaskExecutionStatus{
 const agreement=confirmedAgreement(context,task);
 return !agreement?'concept':agreementPaid(context,agreement.id)?'ready':'awaiting-payment';
}

/** Execution starts only after the task's own agreement is fully signed and paid. */
export function getSponsorTaskExecutionStatus(data:SponsorshipState,task:SponsorTask):SponsorTaskExecutionStatus{
 return taskExecutionStatus(overviewContext(data),task);
}

/** A task is confirmed by its own fully signed agreement, never a sponsor's marketing stage. */
export function isSponsorTaskConfirmed(data:SponsorshipState,task:SponsorTask):boolean{
 return !!confirmedAgreement(overviewContext(data),task);
}

/** All non-cancelled installments must be paid in the invoice ledger. Provider attempts are not accounting evidence. */
export function isSponsorAgreementPaid(data:SponsorshipState,agreementId:string):boolean{
 return agreementPaid(overviewContext(data),agreementId);
}

const byDateAndSponsor=(a:{dueDate:string;sponsorName:string;title:string},b:{dueDate:string;sponsorName:string;title:string})=>(a.dueDate||'9999-12-31').localeCompare(b.dueDate||'9999-12-31')||a.sponsorName.localeCompare(b.sponsorName,'nl')||a.title.localeCompare(b.title,'nl');

/** Current assignments determine each block independently; this selector grants no account permissions. */
export function selectSponsorWeeklyOverview(state:CmsState,userId:string):SponsorWeeklyOverview{
 const result:SponsorWeeklyOverview={actions:[],pendingProposals:[],pendingPayments:[]},data=state.sponsorship;
 if(!data||!userId)return result;
 const context=overviewContext(data);
 for(const task of data.tasks){
  if(task.ownerId!==userId||(task.status!=='open'&&task.status!=='in-progress'))continue;
  const agreement=confirmedAgreement(context,task),sponsor=context.sponsors.get(task.sponsorId);
  if(!agreement||!sponsor||taskExecutionStatus(context,task)!=='ready')continue;
  result.actions.push({taskId:task.id,sponsorId:sponsor.id,agreementId:agreement.id,sponsorName:sponsor.name,title:task.title,dueDate:task.dueDate,status:task.status,agreementHash:agreement.documentHash});
 }
 // Once a proposal has a current formal agreement, that agreement represents the
 // document. A stale proposal status must not duplicate it or resurrect it after signing.
 const formalProposalIds=new Set<string>();
 for(const agreement of context.agreements.values()){
  if(agreement.status==='cancelled'||agreement.cancelledAt||agreement.supersededByProposalId)continue;
  formalProposalIds.add(agreement.sponsorId+'\0'+agreement.proposalId);
  const sponsor=context.sponsors.get(agreement.sponsorId);
  if(!sponsor||sponsor.ownerId!==userId||(agreement.status!=='awaiting-signature'&&agreement.status!=='awaiting-club-signature'))continue;
  result.pendingProposals.push({referenceId:agreement.id,kind:'agreement',sponsorId:sponsor.id,sponsorName:sponsor.name,title:agreement.snapshot.name||agreement.number,status:agreement.status,dueDate:agreement.snapshot.startDate||''});
 }
 for(const proposal of data.proposals){
  const sponsor=context.sponsors.get(proposal.sponsorId);
  if(!sponsor||sponsor.ownerId!==userId||proposal.deletedAt||proposal.supersededByProposalId||proposal.withdrawnAt||!['draft','sent','accepted'].includes(proposal.status)||formalProposalIds.has(proposal.sponsorId+'\0'+proposal.id))continue;
  result.pendingProposals.push({referenceId:proposal.id,kind:'proposal',sponsorId:sponsor.id,sponsorName:sponsor.name,title:proposal.name,status:proposal.status as 'draft'|'sent'|'accepted',dueDate:proposal.startDate||''});
 }
 const assignedAgreements=new Set(data.tasks.filter(task=>task.ownerId===userId&&notDeleted(task)&&confirmedAgreement(context,task)).map(task=>task.agreementId));
 for(const agreement of context.agreements.values()){
  const sponsor=context.sponsors.get(agreement.sponsorId);
  if(agreement.status!=='signed'||!sponsor||(sponsor.ownerId!==userId&&!assignedAgreements.has(agreement.id)))continue;
  const invoices=context.invoices.get(agreement.id)||[];
  if(!invoices.length){
   result.pendingPayments.push({referenceId:agreement.id,kind:'unbilled',sponsorId:sponsor.id,sponsorName:sponsor.name,agreementId:agreement.id,number:agreement.number,title:'Nog te factureren',dueDate:agreement.snapshot.startDate||'',status:'unbilled'});
   continue;
  }
  for(const invoice of invoices)if(invoice.status==='open')result.pendingPayments.push({referenceId:invoice.id,kind:'invoice',sponsorId:sponsor.id,sponsorName:sponsor.name,agreementId:agreement.id,number:invoice.number,title:'Openstaande factuur',dueDate:invoice.dueDate,status:'open',amountCents:invoice.totalCents});
 }
 result.actions.sort((a,b)=>byDateAndSponsor(a,b)||a.taskId.localeCompare(b.taskId));
 result.pendingProposals.sort((a,b)=>byDateAndSponsor(a,b)||a.kind.localeCompare(b.kind)||a.referenceId.localeCompare(b.referenceId));
 result.pendingPayments.sort((a,b)=>byDateAndSponsor(a,b)||a.kind.localeCompare(b.kind)||a.referenceId.localeCompare(b.referenceId));
 return result;
}
