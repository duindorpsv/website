import {test,expect,type Page} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {loginWithEmailCode} from './login-fixture';
import {assertLocalSupabaseTests} from '../helpers/supabase-auth';
import {providerStatusFixture,statusClock} from '../helpers/provider-status-fixture';
import {resendEventTypes} from '../../lib/cms/resend-status';
import {committee} from '../helpers/sponsor-v72-fixture';
import {closeDb} from '../../db';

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

test('sponsor surfaces display confirmed mail and payment events without implying all recipients were delivered',async({page})=>{
 test.setTimeout(90000);const fixture=providerStatusFixture(),data=fixture.state.sponsorship!,sponsor=data.sponsors[0];
 await page.route('**/api/cms/sponsor-workspace?**',async route=>{
  const response=await route.fetch(),scope=await response.json();
  await route.fulfill({response,json:{...scope,state:{...scope.state,...fixture.state},abilities:{...scope.abilities,sponsors:true},userId:committee,currentUser:fixture.state.members[0],staffOptions:fixture.state.members.map(({id,name,active})=>({id,name,active})),context:'local-provider-status-fixture'}});
 });
 await page.route('**/api/sponsorship/concepts/*',route=>route.fulfill({json:{source:fixture.source,html:fixture.conceptHtml,error:'',deliveries:[fixture.concept]}}));
 await page.route('**/api/sponsorship/agreement-composer?**',route=>route.fulfill({json:{source:{...fixture.agreementDelivery,agreementId:fixture.agreement.id},html:'<!doctype html><html lang="nl"><title>Fictieve overeenkomst</title><body>Fictieve overeenkomst voor UI-controle.</body></html>',error:'',deliveries:[fixture.agreementDelivery]}}));
 await page.route('**/api/sponsorship/invoice-mail?**',route=>route.fulfill({json:{invoice:{number:fixture.invoice.number,status:'paid',totalCents:fixture.invoice.totalCents,recipient:sponsor.email},payment:{enabled:true,mode:'live',reason:'',attempt:fixture.invoice.payment},deliveries:[{id:'fixture-invoice-mail',status:'accepted',recipient:sponsor.email,createdAt:fixture.invoice.createdAt,acceptedAt:fixture.invoice.createdAt,error:null,webhook:fixture.invoice.mailDelivery!.webhook}]}}));
 await page.route('**/api/sponsorship/payments?**',route=>route.fulfill({json:{enabled:true,mode:'live',reason:'',attempt:fixture.invoice.payment}}));
 await loginWithEmailCode(page,account.email);await page.goto('/beheer#sponsoring');
 const overview=page.getByRole('region',{name:'E-mail en betaalmeldingen'});
 await expect(overview).toContainText('Bij de mailserver afgeleverd');await expect(overview).toContainText('Niet afgeleverd (bounce)');await expect(overview).toContainText('Mollie · Live');await expect(overview).toContainText('Laatste documentmelding · voorstel');await expect(overview).toContainText('1 × Niet afgeleverd (bounce)');
 const legacyOverview=overview.locator('.sb-row').filter({hasText:fixture.legacyOnlySponsor.name});await expect(legacyOverview).toContainText('1/1 ontvangers met bezorgmelding');await expect(legacyOverview).toContainText('1 × Bij de mailserver afgeleverd');await expect(legacyOverview).not.toContainText('Nog geen mail- of betaalmeldingen');
 await tab(page,'Relaties');const relation=page.getByRole('row').filter({hasText:sponsor.name});await expect(relation).toContainText('Laatste factuur');await expect(relation).toContainText('Bij Mollie gecontroleerd');const legacyRelation=page.getByRole('row').filter({hasText:fixture.legacyOnlySponsor.name});await expect(legacyRelation).toContainText('1/1 ontvangers met bezorgmelding');await expect(legacyRelation).toContainText('1 × Bij de mailserver afgeleverd');await expect(legacyRelation).not.toContainText('Nog geen mail- of betaalmeldingen');
 await relation.getByRole('button',{name:'Dossier',exact:true}).click();const dossier=page.getByRole('dialog');await expect(dossier).toContainText('2/3 ontvangers met bezorgmelding');await expect(dossier).toContainText('1 × Niet afgeleverd (bounce)');await expect(dossier).toContainText('1 ontvanger(s): aflevering niet bevestigd');await expect(dossier).toContainText(fixture.invoice.number);await expect(dossier).toContainText('Webhook ontvangen');await dossier.getByRole('button',{name:'Gesprekken & historie',exact:true}).click();await expect(dossier.getByRole('heading',{name:'Herinneringsmails',exact:true})).toBeVisible();await expect(dossier).toContainText('Spamklacht ontvangen');await expect(dossier).toContainText('1/2 ontvangers met bezorgmelding');await page.keyboard.press('Escape');
 await tab(page,'Voorstellen');const formalProposal=page.getByRole('row').filter({hasText:fixture.formalProposal.name});await expect(formalProposal).toContainText('1 × Niet afgeleverd (bounce)');await expect(formalProposal).not.toContainText('Klikmelding ontvangen');await formalProposal.getByRole('button',{name:'Bekijken',exact:true}).click();await expect(page.getByRole('dialog').getByRole('region',{name:'Documentmail',exact:true})).toContainText('1 × Niet afgeleverd (bounce)');await expect(page.getByRole('dialog').getByRole('region',{name:'Documentmail',exact:true})).not.toContainText('Klikmelding ontvangen');await page.keyboard.press('Escape');const proposal=page.getByRole('row').filter({hasText:fixture.proposal.name});await expect(proposal).toContainText('Klikmelding ontvangen');await proposal.getByRole('button',{name:'Conceptvoorstel versturen',exact:true}).click();let dialog=page.getByRole('dialog');await expect(dialog).toContainText('Klikmelding ontvangen');await dialog.getByRole('button',{name:'Bekijken',exact:true}).click();await expect(dialog).toContainText('providerregistraties');await page.keyboard.press('Escape');
 await tab(page,'Overeenkomsten');const agreement=page.getByRole('row').filter({hasText:fixture.agreement.number});await expect(agreement).toContainText('Bij de mailserver afgeleverd');await agreement.getByRole('button',{name:'Verzendhistorie',exact:true}).click();dialog=page.getByRole('dialog');await expect(dialog).toContainText('Laatste melding');await expect(dialog).not.toContainText('aflevering niet bevestigd');await page.keyboard.press('Escape');
 await tab(page,'Facturen');const invoice=page.getByRole('row').filter({hasText:fixture.invoice.number});await expect(invoice).toContainText('Niet afgeleverd (bounce)');await expect(invoice).toContainText('Mollie · Live');await expect(invoice).toContainText('Bij Mollie gecontroleerd');
 await invoice.getByRole('button',{name:'Verzendhistorie',exact:true}).click();dialog=page.getByRole('dialog');await expect(dialog).toContainText('Niet afgeleverd (bounce)');await expect(dialog.getByRole('button',{name:'Opnieuw versturen',exact:true})).toBeDisabled();await page.keyboard.press('Escape');
 await invoice.getByRole('button',{name:'Betaalstatus',exact:true}).click();dialog=page.getByRole('dialog');await expect(dialog).toContainText('Webhook ontvangen');await expect(dialog).toContainText('Bij Mollie gecontroleerd');await expect(dialog).toContainText('tr_fixtureWebhook');
 for(const width of [1440,390]){await page.setViewportSize({width,height:1000});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);}
});
