import {test,expect,type Page} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {loginWithEmailCode} from './login-fixture';
import {assertLocalSupabaseTests} from '../helpers/supabase-auth';
import {providerStatusFixture,statusClock} from '../helpers/provider-status-fixture';
import {resendEventTypes} from '../../lib/cms/resend-status';
import {committee} from '../helpers/sponsor-v72-fixture';
import {closeDb} from '../../db';
import {assertSponsorStatusSurfaces,assertSponsorStatusTouch} from '../helpers/sponsor-status-browser';

assertLocalSupabaseTests();
// The UI adapter never sends a secret to Resend or creates a payment/email.
test.use({trace:'off',video:'off'});
const account=JSON.parse(readFileSync('.runtime/e2e-account.json','utf8'));
test.afterAll(closeDb);
async function tab(page:Page,name:string){await page.getByRole('navigation',{name:'Sponsoring onderdelen'}).getByRole('button',{name:new RegExp('^'+name+'(?:\\s+\\d+)?$')}).click();}

test('central webhook settings keep the signing secret write-only and explain automatic Mollie callbacks',async({page})=>{
 test.setTimeout(90000);
 const secret='whsec_FICTIONAL_LOCAL_UI_SECRET_1234567890',url=new URL(process.env.APP_BASE_URL!).origin;
 const configuration={resend:{configured:false,url:url+'/api/webhooks/resend',events:[...resendEventTypes],lastReceivedAt:'',source:'none',version:0},mollie:{url:url+'/api/sponsorship/payments/webhook',registration:'per-payment',configured:true,lastReceivedAt:statusClock,lastVerifiedAt:statusClock,lastStatus:'paid',lastErrorCode:''}};
 let writes=0,reject=true;
 await page.route('**/api/cms/webhooks',async route=>{
  if(route.request().method()==='POST'){
   const command=route.request().postDataJSON();expect(command.action).toBe('resend-secret');expect(command.secret).toBe(secret);expect(command.expectedVersion).toBe(configuration.resend.version);expect(command.operationId).toMatch(/^[a-f0-9-]{36}$/);writes++;
   if(reject){reject=false;await route.fulfill({status:422,json:{message:'Rejected '+secret}});return;}
   configuration.resend={...configuration.resend,configured:true,source:'backoffice',version:1};
  }
  await route.fulfill({json:configuration});
 });
 await loginWithEmailCode(page,account.email);await page.goto('/beheer#instellingen');
 await page.getByRole('link',{name:'Resend-webhooks beheren',exact:true}).click();
 const resend=page.getByRole('region',{name:'Resend-webhook',exact:true}),mollie=page.getByRole('region',{name:'Mollie-webhook',exact:true}),input=resend.getByLabel('Resend signing secret',{exact:true});
 await expect(input).toHaveAttribute('type','password');await expect(input).toHaveAttribute('autocomplete','new-password');
 for(const event of ['email.delivered','email.opened','email.clicked','email.bounced','email.complained'])await expect(resend).toContainText(event);
 await expect(mollie).toContainText('Automatisch gekoppeld');await expect(mollie).toContainText('geen aparte webhook of geheime sleutel');await expect(mollie.locator('input[type=password]')).toHaveCount(0);
 await input.fill(secret);await resend.getByRole('button',{name:'Resend-webhook opslaan',exact:true}).click();
 await expect(page.locator('.wh-settings').getByRole('alert')).toContainText('De ondertekeningssleutel kon niet worden opgeslagen');await expect(input).toHaveValue('');await expect(page.locator('body')).not.toContainText(secret);
 await input.fill(secret);await resend.getByRole('button',{name:'Resend-webhook opslaan',exact:true}).click();
 await expect(resend.locator('.wh-state')).toHaveText('Ingesteld');await expect(input).toHaveValue('');await expect(page.locator('body')).not.toContainText(secret);
 await page.reload();await expect(input).toHaveValue('');await expect(resend).toContainText('Er is een sleutel ingesteld');
 expect(writes).toBe(2);
 mkdirSync('.runtime/screenshots/sponsor-webhooks',{recursive:true});
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await page.screenshot({path:`.runtime/screenshots/sponsor-webhooks/settings-${width}.png`,fullPage:true,animations:'disabled'});}
});

async function mockSponsorStatuses(page:Page){
 const fixture=providerStatusFixture(),sponsor=fixture.state.sponsorship!.sponsors[0];
 await page.route('**/api/cms/sponsor-workspace?**',async route=>{
  const response=await route.fetch(),scope=await response.json();
  await route.fulfill({response,json:{...scope,state:{...scope.state,...fixture.state},abilities:{...scope.abilities,sponsors:true},userId:committee,currentUser:fixture.state.members[0],staffOptions:fixture.state.members.map(({id,name,active})=>({id,name,active})),context:'local-provider-status-fixture'}});
 });
 await page.route('**/api/sponsorship/concepts/*',route=>route.fulfill({json:{source:fixture.source,html:fixture.conceptHtml,error:'',deliveries:[fixture.concept]}}));
 await page.route('**/api/sponsorship/agreement-composer?**',route=>route.fulfill({json:{source:{...fixture.agreementDelivery,agreementId:fixture.agreement.id},html:'<!doctype html><html lang="nl"><title>Fictieve overeenkomst</title><body>Fictieve overeenkomst voor UI-controle.</body></html>',error:'',deliveries:[fixture.agreementDelivery]}}));
 await page.route('**/api/sponsorship/invoice-mail?**',route=>route.fulfill({json:{invoice:{number:fixture.invoice.number,status:'paid',totalCents:fixture.invoice.totalCents,recipient:sponsor.email},payment:{enabled:true,mode:'live',reason:'',attempt:fixture.invoice.payment},deliveries:[{id:'fixture-invoice-mail',status:'accepted',recipient:sponsor.email,createdAt:fixture.invoice.createdAt,acceptedAt:fixture.invoice.createdAt,error:null,webhook:fixture.invoice.mailDelivery!.webhook}]}}));
 await page.route('**/api/sponsorship/payments?**',route=>route.fulfill({json:{enabled:true,mode:'live',reason:'',attempt:fixture.invoice.payment}}));
 return fixture;
}

test('email chips and icon actions explain recipient outcomes across every sponsor list',async({page})=>{
 test.setTimeout(120000);const fixture=await mockSponsorStatuses(page);
 await loginWithEmailCode(page,account.email);await page.goto('/beheer#sponsoring');
 await assertSponsorStatusSurfaces(page,fixture);
 mkdirSync('.runtime/screenshots/sponsor-webhooks',{recursive:true});
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:`.runtime/screenshots/sponsor-webhooks/status-chips-${width}.png`,fullPage:true,animations:'disabled'});}
});

test.describe('touch status details',()=>{
 test.use({hasTouch:true,viewport:{width:390,height:844},isMobile:true});
 test('tap opens status information and an icon action can be inspected before execution',async({page})=>{
  test.setTimeout(90000);const fixture=await mockSponsorStatuses(page);
  await loginWithEmailCode(page,account.email);await page.goto('/beheer#sponsoring');
  await assertSponsorStatusTouch(page,fixture);
 });
});
