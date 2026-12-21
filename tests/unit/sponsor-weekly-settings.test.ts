import test from 'node:test';
import assert from 'node:assert/strict';
import {sponsorV72Fixture,committee,signer} from '../helpers/sponsor-v72-fixture';
import {saveSponsorSettings} from '../../lib/cms/sponsorship';
import {defaultSponsorWeeklyActionReminderTemplate} from '../../lib/cms/sponsor-weekly-template';
import {reserveInvoiceNumbers} from '../../lib/cms/invoice-numbering';

test('weekly mail settings reject invalid headers/body and unauthorized saves before changing state',()=>{
 const state=sponsorV72Fixture(),settings=state.sponsorship!.settings,before=JSON.stringify(state);
 for(const patch of [{subject:'Kop\r\nBcc: other@example.invalid'},{subject:'x'.repeat(201)},{intro:'x'.repeat(4001)},{closing:'x'.repeat(4001)}]){
  assert.throws(()=>saveSponsorSettings(state,committee,{...settings,weeklyActionReminderTemplate:{...defaultSponsorWeeklyActionReminderTemplate,...patch}}),/template/);
  assert.equal(JSON.stringify(state),before);
 }
 assert.throws(()=>saveSponsorSettings(state,signer,{...settings,weeklyActionReminderTemplate:defaultSponsorWeeklyActionReminderTemplate}),/beheerrechten/);
 assert.equal(JSON.stringify(state),before);
});

test('legacy settings saves retain the existing weekly template and reserved invoice numbering',()=>{
 const state=sponsorV72Fixture();
 reserveInvoiceNumbers(state.sponsorship!,'sponsors','2026-12-01',3);
 const settings=structuredClone(state.sponsorship!.settings),numbering=structuredClone(settings.invoiceNumbering);
 const template={...defaultSponsorWeeklyActionReminderTemplate,subject:'Jouw {{aantal}} open sponsoracties'};
 saveSponsorSettings(state,committee,{...settings,weeklyActionReminderTemplate:template});
 assert.deepEqual(state.sponsorship!.settings.weeklyActionReminderTemplate,template);
 const {weeklyActionReminderTemplate:omitted,invoiceNumbering:omittedNumbering,...legacy}=state.sponsorship!.settings;
 saveSponsorSettings(state,committee,{...legacy,defaultTerms:'Een andere afspraak'});
 assert.deepEqual(state.sponsorship!.settings.weeklyActionReminderTemplate,template);
 assert.deepEqual(state.sponsorship!.settings.invoiceNumbering,numbering);
 assert.equal(numbering!.sponsors.nextByYear['2026'],4);
 assert.equal(state.sponsorship!.settings.defaultTerms,'Een andere afspraak');
});
