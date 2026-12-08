import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sponsorWeeklyWindow,sponsorWeeklySlotActive,selectSponsorWeeklyActions} from '../../lib/cms/sponsor-weekly-schedule';
import {createSponsorshipSeed} from '../../lib/cms/sponsorship';
import {emptyState} from '../../lib/server/records';
import type {Sponsor,SponsorAgreement,SponsorInvoice,SponsorTask} from '../../lib/cms/sponsorship-types';

test('weekly sponsor schedule is Amsterdam Monday noon across winter, summer and DST transitions',()=>{
 for(const [before,at,week] of [
  ['2026-01-05T10:59:59.999Z','2026-01-05T11:00:00Z','2026-01-05'],
  ['2026-07-06T09:59:59.999Z','2026-07-06T10:00:00Z','2026-07-06'],
  ['2026-03-30T09:59:59.999Z','2026-03-30T10:00:00Z','2026-03-30'],
  ['2026-10-26T10:59:59.999Z','2026-10-26T11:00:00Z','2026-10-26']
 ]){
  assert.equal(sponsorWeeklyWindow(new Date(before)),null);
  const window=sponsorWeeklyWindow(new Date(at));assert.ok(window);assert.equal(window.weekStart,week);assert.equal(Date.parse(window.scheduledAt),Date.parse(at));
  assert.deepEqual(sponsorWeeklyWindow(new Date(Date.parse(at)+3*86400000)),window,'A missed scan catches up in the same week');
 }
 assert.equal(sponsorWeeklyWindow(new Date('2026-07-05T22:00:00Z')),null,'The new local Monday starts before UTC midnight and does not backfill Sunday');
 assert.equal(sponsorWeeklyWindow(new Date('2026-10-25T23:00:00Z')),null);
 assert.equal(sponsorWeeklyWindow(new Date('2027-01-04T11:00:00Z'))?.weekStart,'2027-01-04');
});

test('activation on Tuesday skips its old Monday and persists into the next Monday and catch-up scans',()=>{
 const activated='2026-12-01T09:00:00Z';
 assert.equal(sponsorWeeklySlotActive(sponsorWeeklyWindow(new Date('2026-12-01T13:00:00Z')),activated),false);
 assert.equal(sponsorWeeklySlotActive(sponsorWeeklyWindow(new Date('2026-12-06T20:00:00Z')),activated),false);
 assert.equal(sponsorWeeklySlotActive(sponsorWeeklyWindow(new Date('2026-12-07T10:59:59Z')),activated),false);
 assert.equal(sponsorWeeklySlotActive(sponsorWeeklyWindow(new Date('2026-12-07T11:00:00Z')),activated),true);
 assert.equal(sponsorWeeklySlotActive(sponsorWeeklyWindow(new Date('2026-12-09T14:00:00Z')),activated),true);
 assert.equal(sponsorWeeklySlotActive(sponsorWeeklyWindow(new Date('2026-12-07T11:00:00Z')),'2026-12-07T10:00:00Z'),true,'Monday installation before noon keeps the upcoming noon slot');
});

test('weekly actions require an explicit owner, unfinished task, existing sponsor and paid signed matching agreement',()=>{
 const state=emptyState();state.sponsorship=createSponsorshipSeed();
 const company={id:'sponsor',name:'Fictieve sponsor',stage:'active',ownerId:'owner'} as Sponsor;
 const agreement={id:'signed',sponsorId:company.id,status:'signed',documentHash:'fixed',snapshot:{name:'Overeenkomst',startDate:''}} as SponsorAgreement;
 const task={id:'task',sponsorId:company.id,agreementId:agreement.id,ownerId:'owner',title:'Logo plaatsen',dueDate:'2026-12-08',status:'open'} as SponsorTask;
 state.sponsorship.sponsors=[company];state.sponsorship.agreements=[agreement];state.sponsorship.tasks=[task];
 state.sponsorship.invoices=[{id:'invoice',sponsorId:company.id,agreementId:agreement.id,status:'paid'} as SponsorInvoice];
 assert.deepEqual(selectSponsorWeeklyActions(state,'owner').map(a=>a.taskId),['task']);
 assert.equal(selectSponsorWeeklyActions(state,'other').length,0);
 for(const change of [{ownerId:''},{ownerId:'other'},{status:'done'},{agreementId:''},{sponsorId:'other'}]){
  state.sponsorship.tasks=[{...task,...change} as SponsorTask];assert.equal(selectSponsorWeeklyActions(state,'owner').length,0,JSON.stringify(change));
 }
 state.sponsorship.tasks=[task];
 for(const status of ['awaiting-signature','awaiting-club-signature','cancelled'] as const){state.sponsorship.agreements=[{...agreement,status}];assert.equal(selectSponsorWeeklyActions(state,'owner').length,0);}
 state.sponsorship.agreements=[agreement];
 for(const stage of ['lead','contacted','proposal','former'] as const){state.sponsorship.sponsors=[{...company,stage}];assert.equal(selectSponsorWeeklyActions(state,'owner').length,1,'A marketing stage change does not complete a signed obligation');}
 state.sponsorship.sponsors=[{...company,deletedAt:'2026-12-01'} as Sponsor];assert.equal(selectSponsorWeeklyActions(state,'owner').length,0);
 state.sponsorship.sponsors=[company];state.sponsorship.tasks=[{...task,id:'later',dueDate:''},{...task,id:'working',status:'in-progress'},{...task,id:'earlier',dueDate:'2026-12-01'}];
 assert.deepEqual(selectSponsorWeeklyActions(state,'owner').map(a=>a.taskId),['earlier','working','later']);
});
