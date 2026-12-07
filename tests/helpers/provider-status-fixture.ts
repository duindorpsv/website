import {sponsorV72Fixture,committee} from './sponsor-v72-fixture';
import {calculateSponsorProposalTotals,createSponsorProposal,getSponsorAgreementDraftSource,sendSponsorProposal} from '../../lib/cms/sponsorship';
import {getSponsorConceptSource,getSponsorConceptHtml} from '../../lib/cms/sponsor-concept';
import {recordSponsorAgreementDelivery} from '../../lib/cms/sponsor-agreement-delivery';
import type {SponsorConceptDelivery} from '../../lib/cms/sponsor-concept';
import type {SponsorInvoice} from '../../lib/cms/sponsorship-types';
import type {ResendDeliveryStatus} from '../../lib/cms/resend-status';

export const statusClock='2026-11-30T12:05:00.000Z';
export function resendFixture(status:ResendDeliveryStatus['status']):ResendDeliveryStatus{return {status,lastEventAt:statusClock,deliveredAt:['delivered','opened','clicked'].includes(status)?'2026-11-30T12:01:00.000Z':'',openedAt:['opened','clicked'].includes(status)?'2026-11-30T12:02:00.000Z':'',clickedAt:status==='clicked'?statusClock:'',problemAt:['bounced','failed','complained','suppressed'].includes(status)?statusClock:''};}

/** Local UI adapter data: never creates provider traffic or production records. */
export function providerStatusFixture(){
 const state=sponsorV72Fixture(),data=state.sponsorship!,sponsor=data.sponsors[0];
 const proposal=createSponsorProposal(state,committee,sponsor.id,data.packages[0].id);proposal.name='Fictief concept met klikmelding';
 const source=getSponsorConceptSource(state,committee,proposal.id);
 const concept: SponsorConceptDelivery={...source,id:'fixture-concept-delivery',recipient:sponsor.email,subject:'Fictief concept',message:'Een fictief persoonlijk bericht.',createdAt:'2026-11-30T12:00:00.000Z',createdBy:committee,status:'accepted',acceptedAt:'2026-11-30T12:00:01.000Z',error:'',providerId:'fixture-resend-concept',webhook:resendFixture('clicked')};
 data.conceptDeliveries=[concept];
 const agreementProposal=createSponsorProposal(state,committee,sponsor.id,data.packages[0].id,'agreement');agreementProposal.name='Fictieve overeenkomst met bezorgmelding';
 const draft=getSponsorAgreementDraftSource(state,committee,agreementProposal.id);
 const agreementDelivery=recordSponsorAgreementDelivery(state,committee,{proposalId:agreementProposal.id},{recipient:sponsor.email,subject:'Fictieve overeenkomst',message:'Een vastgelegd persoonlijk bericht.',expectedHash:draft.documentHash});
 Object.assign(data.agreementDeliveries![0],{status:'accepted',acceptedAt:'2026-11-30T12:00:01.000Z',webhook:resendFixture('delivered')});
 const agreement=data.agreements.find(row=>row.id===agreementDelivery.agreementId)!;
 const legacyProposal=createSponsorProposal(state,committee,sponsor.id,data.packages[0].id,'agreement');legacyProposal.name='Fictieve overeenkomst met meerdere ontvangers';
 const legacyDraft=getSponsorAgreementDraftSource(state,committee,legacyProposal.id);
 const legacyDelivery=recordSponsorAgreementDelivery(state,committee,{proposalId:legacyProposal.id},{recipient:sponsor.email,subject:'Fictieve meerdere ontvangers',message:'Een vastgelegd bericht.',expectedHash:legacyDraft.documentHash});
 data.agreementDeliveries=data.agreementDeliveries!.filter(row=>row.id!==legacyDelivery.id);
 data.documentMails=[{referenceId:legacyDelivery.agreementId,phase:'agreement',status:'accepted',recipients:3,accepted:3,failed:0,acceptedAt:'2026-11-30T12:00:01.000Z',webhookSummary:{recipients:3,received:2,counts:{delivered:1,bounced:1},lastEventAt:statusClock}}];
 const invoice:SponsorInvoice={id:'fixture-invoice',sponsorId:sponsor.id,agreementId:agreement.id,number:'DSV-2026-09001',issueDate:'2026-11-30',dueDate:'2026-12-30',status:'paid',lines:structuredClone(agreement.snapshot.lines),discountCents:agreement.snapshot.discountCents,packageDiscountCents:agreement.snapshot.packageDiscountCents,totalCents:calculateSponsorProposalTotals(agreement.snapshot).totalCents,paidAt:statusClock,paymentMethod:'mollie',createdAt:'2026-11-30T12:00:00.000Z',payment:{id:'fixture-attempt',status:'paid',providerId:'tr_fixtureWebhook',checkoutUrl:'https://www.mollie.com/checkout/fixtureWebhook',errorCode:null,mode:'live',webhookReceivedAt:'2026-11-30T12:04:00.000Z',verifiedAt:statusClock,providerStatus:'paid'},mailDelivery:{status:'accepted',recipient:sponsor.email,createdAt:'2026-11-30T12:00:00.000Z',webhook:resendFixture('bounced')}};
 const earlierReviewInvoice:SponsorInvoice={...structuredClone(invoice),id:'fixture-earlier-review-invoice',agreementId:legacyDelivery.agreementId,number:'DSV-2026-08999',status:'open',paidAt:'',createdAt:'2026-11-29T12:00:00.000Z',mailDelivery:undefined,payment:{...invoice.payment!,id:'fixture-review-attempt',status:'review',reviewReason:'reversal',providerId:'tr_fixtureEarlierReview',checkoutUrl:null}};
 data.invoices=[invoice,earlierReviewInvoice];
 data.reminderMails=[{id:'fixture-reminder-a',sponsorId:sponsor.id,referenceId:agreement.id,kind:'signature',status:'accepted',createdAt:'2026-11-30T12:06:00.000Z',acceptedAt:'2026-11-30T12:06:01.000Z',webhook:resendFixture('complained')},{id:'fixture-reminder-b',sponsorId:sponsor.id,referenceId:agreement.id,kind:'signature',status:'accepted',createdAt:'2026-11-30T12:06:00.000Z',acceptedAt:'2026-11-30T12:06:01.000Z'}];
 const legacyOnlySponsor={...structuredClone(sponsor),id:'fixture-legacy-only-sponsor',name:'Historische partner met alleen documentmeldingen'};
 legacyOnlySponsor.businessDetails={...legacyOnlySponsor.businessDetails!,legalName:legacyOnlySponsor.name};
 data.sponsors.push(legacyOnlySponsor);
 const legacyOnlyProposal=createSponsorProposal(state,committee,legacyOnlySponsor.id,data.packages[0].id,'agreement');
 const legacyOnlyDraft=getSponsorAgreementDraftSource(state,committee,legacyOnlyProposal.id);
 const legacyOnlyDelivery=recordSponsorAgreementDelivery(state,committee,{proposalId:legacyOnlyProposal.id},{recipient:legacyOnlySponsor.email,subject:'Fictieve oudere documentmail',message:'Een oudere verzendroute met bevestigde terugmelding.',expectedHash:legacyOnlyDraft.documentHash});
 data.agreementDeliveries=data.agreementDeliveries!.filter(row=>row.id!==legacyOnlyDelivery.id);
 data.documentMails.push({referenceId:legacyOnlyDelivery.agreementId,phase:'agreement',status:'partial',recipients:2,accepted:1,failed:1,acceptedAt:'2026-11-30T12:00:01.000Z',webhookSummary:{recipients:2,received:1,counts:{delivered:1},lastEventAt:statusClock}});
 const formalProposal=createSponsorProposal(state,committee,sponsor.id,data.packages[0].id);formalProposal.name='Vastgezet voorstel met bounce na eerder concept';
 const olderConceptSource=getSponsorConceptSource(state,committee,formalProposal.id);
 data.conceptDeliveries.push({...olderConceptSource,id:'fixture-older-clicked-concept',recipient:sponsor.email,subject:'Ouder concept',message:'Een eerder besproken concept.',createdAt:'2026-11-29T12:00:00.000Z',createdBy:committee,status:'accepted',acceptedAt:'2026-11-29T12:00:01.000Z',error:'',providerId:'fixture-resend-older-concept',webhook:{...resendFixture('clicked'),lastEventAt:'2026-11-29T12:05:00.000Z'}});
 sendSponsorProposal(state,committee,formalProposal.id);
 data.documentMails.push({referenceId:formalProposal.id,phase:'proposal',status:'accepted',recipients:1,accepted:1,failed:0,acceptedAt:'2026-11-30T12:06:01.000Z',webhookSummary:{recipients:1,received:1,counts:{bounced:1},lastEventAt:'2026-11-30T12:07:00.000Z'}});
 const untouchedSponsor={...structuredClone(sponsor),id:'fixture-untouched-sponsor',name:'Partner zonder verzendmeldingen'};data.sponsors.push(untouchedSponsor);
 return {state,untouchedSponsor,earlierReviewInvoice,proposal,concept,source,conceptHtml:getSponsorConceptHtml(source),agreement,agreementDelivery:data.agreementDeliveries[0],legacyAgreementId:legacyDelivery.agreementId,legacyOnlySponsor,formalProposal,invoice};
}
