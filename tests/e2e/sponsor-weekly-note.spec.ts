import {test,expect,type Page} from '@playwright/test';
import {mkdirSync,readFileSync} from 'node:fs';
import {loginWithEmailCode} from './login-fixture';
import {assertLocalSupabaseTests} from '../helpers/supabase-auth';
import {sponsorV72Fixture,committee} from '../helpers/sponsor-v72-fixture';
import type {SponsorWeeklyActionNote} from '../../lib/cms/sponsor-weekly-note';
import {closeDb} from '../../db';

assertLocalSupabaseTests();
test.use({trace:'off',video:'off'});
const account=JSON.parse(readFileSync('.runtime/e2e-account.json','utf8'));
test.afterAll(closeDb);

function reminder():SponsorWeeklyActionNote{return {
 id:'fictitious-personal-weekly-note',weekStart:'2026-11-30',createdAt:'2026-11-30T11:00:00.000Z',mailStatus:'accepted',acceptedAt:'2026-11-30T11:00:05.000Z',
 actions:[{taskId:'weekly-board',sponsorId:'sponsor-dg',sponsorName:'Fictieve sponsor',title:'Reclamebord plaatsen',dueDate:'2026-12-07',status:'open'},{taskId:'weekly-website',sponsorId:'sponsor-dg',sponsorName:'Fictieve sponsor',title:'Websitevermelding met een uitzonderlijk lange toelichting die op een klein scherm netjes moet afbreken',dueDate:'2026-12-14',status:'in-progress'}],
};}

/** Local response adapter: navigation and details never queue sponsor mail. */
async function mockWeeklyNote(page:Page,current:()=>SponsorWeeklyActionNote|undefined){
 const fixture=sponsorV72Fixture(),data=fixture.sponsorship!,note=reminder();
 data.agreements=[{id:'fictitious-signed-agreement',sponsorId:'sponsor-dg',proposalId:'fictitious-weekly-proposal',number:'WEEKLY-PROBE',version:1,status:'signed',snapshot:{name:'Fictieve bevestigde sponsorafspraken',sponsorName:'Fictieve sponsor',sponsorAddress:'Teststraat 1',sponsorEmail:'sponsor@example.invalid',season:'2026/2027',startDate:'2026-08-01',endDate:'2027-07-31',paymentTerms:'',terms:'',lines:[],discountCents:0,capturedAt:note.createdAt},documentHash:'fictitious-weekly-hash',signatures:[],createdAt:note.createdAt,signedAt:note.createdAt}];
 data.invoices=[{id:'fictitious-paid-invoice',sponsorId:'sponsor-dg',agreementId:'fictitious-signed-agreement',number:'WEEKLY-PAID-PROBE',issueDate:'2026-11-30',dueDate:'2026-12-07',status:'paid',lines:[],discountCents:0,totalCents:0,paidAt:note.createdAt,paymentMethod:'manual',createdAt:note.createdAt}];
 data.tasks=note.actions.map(action=>({id:action.taskId,sponsorId:action.sponsorId,agreementId:'fictitious-signed-agreement',title:action.title,kind:'other',status:action.status,ownerId:committee,dueDate:action.dueDate,note:'',proofUrl:'',visibleToSponsor:true,createdAt:note.createdAt,completedAt:''}));
 await page.route('**/api/cms/sponsor-workspace?**',async route=>{
  expect(route.request().method()).toBe('GET');
  const response=await route.fetch(),scope=await response.json();
  await route.fulfill({response,json:{...scope,state:{...scope.state,...fixture},abilities:{...scope.abilities,sponsors:true},userId:committee,currentUser:fixture.members[0],staffOptions:fixture.members.map(({id,name,active})=>({id,name,active})),weeklyActionReminder:current(),context:'fictitious-personal-weekly-note'}});
 });
}

test('personal weekly note lists assigned actions, explains its mail status and opens execution without an empty placeholder',async({page})=>{
 test.setTimeout(90000);
 let current:SponsorWeeklyActionNote|undefined=reminder();await mockWeeklyNote(page,()=>current);
 await page.setViewportSize({width:1440,height:1000});await loginWithEmailCode(page,account.email);await page.goto('/beheer#sponsoring');
 const note=page.getByRole('region',{name:'Jouw wekelijkse sponsoracties',exact:true});
 await expect(note.getByRole('listitem')).toHaveCount(2);await expect(note).toContainText('Week van 30 nov 2026');await expect(note).toContainText('Reclamebord plaatsen');await expect(note).toContainText('Uiterlijk 7 dec 2026');await expect(note).not.toContainText('Resend');
 const chip=note.getByRole('button',{name:'E-mailstatus: E-mail verzonden',exact:true});await chip.hover();
 const details=page.getByRole('dialog',{name:'E-mailstatus',exact:true});await expect(details).toBeVisible();await expect(details).toContainText('Wekelijkse herinnering');await expect(details).toContainText('De aflevering is nog niet bevestigd');
 await page.keyboard.press('Escape');await expect(details).toHaveCount(0);
 await note.getByRole('button',{name:'Bekijk uitvoering',exact:true}).click();await expect(page.getByRole('heading',{name:'Een belofte is pas af als hij is uitgevoerd.',exact:true})).toBeVisible();
 const group=page.locator('.sb-task-group').filter({hasText:'Fictieve sponsor'});await expect(group).toHaveCount(1);await expect(group).not.toHaveAttribute('open','');
 await group.locator('summary').click();await expect(group.getByRole('button',{name:'Reclamebord plaatsen afronden',exact:true})).toBeVisible();
 current=undefined;await page.reload();await expect(page.getByRole('navigation',{name:'Sponsoring onderdelen',exact:true})).toBeVisible();await expect(note).toHaveCount(0);
 current={...reminder(),actions:[]};await page.reload();await expect(page.getByRole('navigation',{name:'Sponsoring onderdelen',exact:true})).toBeVisible();await expect(note).toHaveCount(0);
});

test.describe('personal weekly note on touch',()=>{
 test.use({hasTouch:true,viewport:{width:390,height:844},isMobile:true});
 test('tap shows queued mail details and long action text stays inside the viewport',async({page})=>{
  test.setTimeout(90000);const current={...reminder(),mailStatus:'queued' as const,acceptedAt:''};await mockWeeklyNote(page,()=>current);
  await loginWithEmailCode(page,account.email);await page.goto('/beheer#sponsoring');
  const note=page.getByRole('region',{name:'Jouw wekelijkse sponsoracties',exact:true});await expect(note.getByRole('listitem')).toHaveCount(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await note.getByRole('button',{name:'E-mailstatus: E-mail in wachtrij',exact:true}).tap();const details=page.getByRole('dialog',{name:'E-mailstatus',exact:true});await expect(details).toBeVisible();await expect(details).toContainText('Deze e-mail staat klaar en wordt nog verstuurd.');
  expect(await details.evaluate(element=>{const box=element.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth;})).toBe(true);
  await details.getByRole('button',{name:'Statusdetails sluiten',exact:true}).tap();await expect(details).toHaveCount(0);
  mkdirSync('.runtime/screenshots/sponsor-weekly-note',{recursive:true});await note.screenshot({path:'.runtime/screenshots/sponsor-weekly-note/personal-note-390.png',animations:'disabled'});
  await note.getByRole('button',{name:'Bekijk uitvoering',exact:true}).tap();await expect(page.getByRole('heading',{name:'Een belofte is pas af als hij is uitgevoerd.',exact:true})).toBeVisible();
 });
});
