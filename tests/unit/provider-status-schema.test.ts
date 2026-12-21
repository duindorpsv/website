import assert from 'node:assert/strict';
import test from 'node:test';
import {parseCmsState} from '../../lib/cms/validation';
import {calculateSponsorProposalTotals} from '../../lib/cms/sponsorship';
import {providerStatusFixture} from '../helpers/provider-status-fixture';

function backup(){const fixture=providerStatusFixture(),state=fixture.state;state.roles.push({id:'admin',name:'Beheerder',description:'',teamScoped:false,permissions:['news','pages','media','people','forms','settings','users','publish']});state.members.push({id:'fixture-admin',name:'Fictieve beheerder',email:'beheer@example.invalid',roleId:'admin',teamIds:[],active:true});return fixture;}

test('CMS validation preserves provider projections without rewriting captured document bytes',()=>{
 const fixture=backup(),bytes=fixture.agreement.snapshotBytes;
 const parsed=parseCmsState(JSON.stringify(fixture.state));
 assert.deepEqual(parsed.sponsorship!.conceptDeliveries![0].webhook,fixture.concept.webhook);
 assert.deepEqual(parsed.sponsorship!.agreementDeliveries![0].webhook,fixture.agreementDelivery.webhook);
 assert.deepEqual(parsed.sponsorship!.reminderMails,fixture.state.sponsorship!.reminderMails);
 assert.deepEqual(parsed.sponsorship!.documentMails,fixture.state.sponsorship!.documentMails);
 assert.deepEqual(parsed.sponsorship!.invoices[0].payment,fixture.invoice.payment);
 assert.deepEqual(parsed.sponsorship!.invoices[0].mailDelivery,fixture.invoice.mailDelivery);
 assert.equal(parsed.sponsorship!.agreements.find(row=>row.id===fixture.agreement.id)!.snapshotBytes,bytes);
});

test('donor invoice projections retain their separate payment mode and delivery receipt',()=>{
 const fixture=backup(),person={id:'fixture-donor',name:'Fictieve donateur',kind:'person' as const,email:'donor@example.invalid',phone:'',address:'',postalCode:'',city:'',notes:'',active:true,createdAt:'2026-11-30T12:00:00.000Z',updatedAt:'2026-11-30T12:00:00.000Z'},contribution={id:'fixture-contribution',donorId:person.id,itemId:'',description:'Fictieve bijdrage',quantity:1,unitPriceCents:10000,taxRate:'21' as const,startDate:'2026-11-30',endDate:'',status:'active' as const,createdAt:person.createdAt,updatedAt:person.updatedAt},line={...contribution,id:'fixture-donor-line',name:contribution.description},totals=calculateSponsorProposalTotals({lines:[line],discountCents:0});
 const donorInvoice={id:'fixture-donor-invoice',donorId:person.id,contributionId:contribution.id,number:'DON-2026-09001',issueDate:'2026-11-30',dueDate:'2026-12-30',status:'open' as const,recipient:person,lines:[line],totals,totalCents:totals.totalCents,paidAt:'',createdAt:person.createdAt,payment:{...fixture.invoice.payment!,mode:'test' as const},mailDelivery:fixture.invoice.mailDelivery};
 fixture.state.sponsorship!.donors={people:[person],contributions:[contribution],invoices:[donorInvoice]};
 const parsed=parseCmsState(JSON.stringify(fixture.state));assert.deepEqual(parsed.sponsorship!.donors!.invoices[0].payment,donorInvoice.payment);assert.deepEqual(parsed.sponsorship!.donors!.invoices[0].mailDelivery,donorInvoice.mailDelivery);assert.equal(parsed.sponsorship!.donors!.invoices[0].status,'open');
});

test('CMS validation rejects malformed provider timestamps, counts and unrecognized projection fields',()=>{
 for(const mutate of [
  (value:ReturnType<typeof backup>)=>{value.state.sponsorship!.conceptDeliveries![0].webhook!.lastEventAt='bad-date';},
  (value:ReturnType<typeof backup>)=>{value.state.sponsorship!.documentMails![0].webhookSummary!.received=3;},
  (value:ReturnType<typeof backup>)=>{Object.assign(value.state.sponsorship!.agreementDeliveries![0].webhook!,{secret:'must-not-be-a-projection'});},
  (value:ReturnType<typeof backup>)=>{value.invoice.payment!.verifiedAt='bad-date';},
  (value:ReturnType<typeof backup>)=>{value.invoice.payment!.checkoutUrl='https://untrusted.example.invalid/checkout';},
 ]){const value=backup();mutate(value);assert.throws(()=>parseCmsState(JSON.stringify(value.state)),/ongeldig/i);}
});
