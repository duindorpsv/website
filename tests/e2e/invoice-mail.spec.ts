import {test,expect} from '@playwright/test';
import {mkdirSync} from 'node:fs';
import {loginWithEmailCode} from './login-fixture';
import {assertLocalSupabaseTests} from '../helpers/supabase-auth';
import {calculateSponsorTotals} from '../../lib/cms/sponsorship';
import {closeDb,sqlClient} from '../../db';
import {getAuth,deliverEmailCode} from '../../lib/server/auth';

assertLocalSupabaseTests();
// Only the local login is real. Invoice and provider responses below are synthetic.
test.use({trace:'off',video:'off'});
test.afterAll(closeDb);

test('invoice mail confirms its accepted receipt before closing once, keeps failed sends open and aborts on navigation',async({page})=>{
 test.setTimeout(120000);
 const email='invoice-ui-'+crypto.randomUUID()+'@example.invalid';
 const {user:account}=await getAuth().api.createUser({body:{email,name:'Fictieve factuurbeheerder voor browserproef',password:crypto.randomUUID()+crypto.randomUUID()}});
 await sqlClient()`insert into cms_memberships(user_id,role_id) values (${account.id},'admin')`;
 const sponsorId=crypto.randomUUID(),donorId=crypto.randomUUID(),createdAt=new Date().toISOString(),recipient='fictieve-factuur@example.invalid';
 const line={id:crypto.randomUUID(),itemId:'',name:'Fictieve clubbijdrage',description:'Uitsluitend lokale browserproef',quantity:1,unitPriceCents:2500,taxRate:'exempt' as const};
 const totals=calculateSponsorTotals([line]);
 const sponsorInvoice={id:sponsorId,sponsorId:'fictieve-ui-sponsor',agreementId:'fictieve-ui-overeenkomst',number:'UI-SP-2026-001',issueDate:'2026-11-27',dueDate:'2026-12-27',status:'open',lines:[line],discountCents:0,totalCents:2500,paidAt:'',paymentMethod:'none',createdAt};
 const donorInvoice={id:donorId,donorId:'fictieve-ui-donateur',contributionId:'fictieve-ui-bijdrage',number:'UI-DN-2026-001',issueDate:'2026-11-27',dueDate:'2026-12-27',status:'open',recipient:{id:'fictieve-ui-donateur',name:'Fictieve factuurontvanger',kind:'person',email:recipient,phone:'',address:'Fictief Duinpad 1',postalCode:'2566 AA',city:'Den Haag',notes:'',active:true,createdAt,updatedAt:createdAt},issuer:{legalName:'Duindorp SV',address:'Fictieve clubstraat 1',companyNumber:'',email:'club@example.invalid'},lines:[line],totals,totalCents:2500,paidAt:'',createdAt,mailStatus:'accepted'};
 type Delivery={id:string;status:'queued'|'accepted'|'failed';recipient:string;createdAt:string;acceptedAt:string;error:string};
 const deliveries:{sponsors:Delivery[];donors:Delivery[]}={sponsors:[],donors:[]};
 const commands:{sourceKind:'sponsors'|'donors';sourceId:string;operationId:string;action:string;deliveryId?:string}[]=[];
 let rejectFirst=true,queuedReads=0,mode:'test'|'live'='live',paymentEnabled=true,paymentReason='',expiredAttempt=false,settingsAllowed=true,failStatusAfterDonorPost=false,nextOutcome:'accepted'|'failed'|'pending'='accepted',mailReads=0,retryQueued=false,failSponsorRead=false;
 await page.route('**/api/cms/sponsor-workspace?**',async route=>{
  const response=await route.fetch(),body=await response.json();
  if(response.ok()&&body.state?.sponsorship){
   const sponsorship=body.state.sponsorship;
   body.abilities={...body.abilities,settings:settingsAllowed};
   sponsorship.invoices=[sponsorInvoice];
   sponsorship.donors={people:[donorInvoice.recipient],contributions:[],invoices:[donorInvoice]};
  }
  await route.fulfill({response,json:body});
 });
 await page.route('**/api/sponsorship/invoice-mail**',async route=>{
  if(route.request().method()==='GET'){
   mailReads++;
   if(failStatusAfterDonorPost){failStatusAfterDonorPost=false;await route.abort('connectionreset');return;}
   const sourceKind=new URL(route.request().url()).searchParams.get('sourceKind') as 'sponsors'|'donors';
   if(sourceKind==='sponsors'&&failSponsorRead){failSponsorRead=false;await route.abort('connectionreset');return;}
   if(deliveries[sourceKind].some(row=>row.status==='queued')&&++queuedReads>=2&&nextOutcome!=='pending'){const delivery=deliveries[sourceKind].find(row=>row.status==='queued')!;delivery.status=nextOutcome==='failed'?'failed':'accepted';delivery.acceptedAt=nextOutcome==='failed'?'':createdAt;delivery.error=nextOutcome==='failed'?'Fictieve tijdelijke verzendfout':'';}
   const invoice=sourceKind==='sponsors'?sponsorInvoice:donorInvoice;
   await route.fulfill({json:{ok:true,invoice:{number:invoice.number,status:invoice.status,totalCents:invoice.totalCents,recipient},payment:{enabled:paymentEnabled,mode,reason:paymentReason,attempt:expiredAttempt?{id:'expired-fixture',status:'expired',mode:'live',errorCode:null,webhookReceivedAt:'',verifiedAt:createdAt,providerStatus:'expired'}:null},deliveries:deliveries[sourceKind]}});return;
  }
  const command=route.request().postDataJSON();commands.push(command);
  if(rejectFirst){rejectFirst=false;await route.abort('connectionreset');return;}
  let delivery:Delivery;
  if(command.action==='retry'){
   delivery=deliveries[command.sourceKind as 'sponsors'|'donors'].find(row=>row.id===command.deliveryId)!;
   expect(delivery).toBeTruthy();delivery.status=retryQueued?'queued':'accepted';delivery.error='';if(retryQueued){queuedReads=0;failSponsorRead=true;}
  }else{
   delivery={id:crypto.randomUUID(),status:commands.length===2||nextOutcome!=='accepted'?'queued':'accepted',recipient,createdAt,acceptedAt:'',error:''};
   deliveries[command.sourceKind as 'sponsors'|'donors'].unshift(delivery);
  }
  if(command.sourceKind==='sponsors'&&nextOutcome==='failed')failSponsorRead=true;
  if(command.sourceKind==='donors')failStatusAfterDonorPost=true;
  await route.fulfill({json:{ok:true,delivery}});
 });
 await page.setViewportSize({width:1440,height:1000});
 // Deliver only this fixture's login mail; payment fixture jobs must stay untouched.
 const deliveredLogin=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/auth/email-code/request'&&response.request().method()==='POST').then(async response=>{
  if(!response.ok()){console.info('Rejected local fixture login',response.status(),await response.json());return;}
  const sql=sqlClient(),[job]=await sql`select id,operation_id,payload from cms_jobs where kind='auth-code-mail' and status='pending' and payload->>'email'=${account.email} order by created_at desc limit 1`;
  expect(job).toBeTruthy();expect(job.payload.email).toBe(account.email);
  await deliverEmailCode(job.payload,'<'+job.operation_id+'@duindorp.invalid>');
  await sql`update cms_jobs set status='done' where id=${job.id} and kind='auth-code-mail' and payload->>'email'=${account.email}`;
 });
 await Promise.all([loginWithEmailCode(page,account.email),deliveredLogin]);
 await page.goto('/beheer#sponsoring');
 await page.getByRole('navigation',{name:'Sponsoring onderdelen'}).getByRole('button',{name:'Facturen',exact:false}).click();
 await page.getByRole('row').filter({hasText:sponsorInvoice.number}).getByRole('button',{name:'Factuur versturen',exact:true}).click();
 let dialog=page.getByRole('dialog');
 await expect(dialog).toContainText(recipient);
 await expect(dialog).toContainText('Inloggen is niet nodig');
 // A connected route can require a catalog refresh. Show the real reason,
 // retain the send guard and never claim that an expired attempt disconnected it.
 paymentEnabled=false;paymentReason='Vernieuw eerst de profiel- en balanscatalogus.';expiredAttempt=true;
 await dialog.getByRole('button',{name:'Status verversen',exact:true}).click();
 await expect(dialog).toContainText(paymentReason);await expect(dialog).toContainText('Betaalpoging verlopen');
 await expect(dialog).not.toContainText('Stel Mollie in');await expect(dialog.getByRole('link',{name:'Mollie-instellingen bekijken',exact:true})).toBeVisible();
 await expect(dialog.getByRole('button',{name:'Factuur versturen',exact:true})).toBeDisabled();expect(commands).toHaveLength(0);
 settingsAllowed=false;await dialog.locator('.mip-actions').getByRole('button',{name:'Sluiten',exact:true}).click();
 await page.reload();await page.getByRole('navigation',{name:'Sponsoring onderdelen'}).getByRole('button',{name:'Facturen',exact:false}).click();
 await page.getByRole('row').filter({hasText:sponsorInvoice.number}).getByRole('button',{name:'Factuur versturen',exact:true}).click();dialog=page.getByRole('dialog',{name:'Factuur versturen',exact:true});
 await expect(dialog).toContainText(paymentReason);await expect(dialog.getByRole('link',{name:'Mollie-instellingen bekijken',exact:true})).toHaveCount(0);await expect(dialog).toContainText('Een beheerder kan de betaalinstellingen controleren.');
 paymentEnabled=true;paymentReason='';await dialog.getByRole('button',{name:'Status verversen',exact:true}).click();
 await expect(dialog.getByRole('button',{name:'Factuur versturen',exact:true})).toBeEnabled();await expect(dialog).not.toContainText('betaalinstellingen controleren');await expect(dialog).toContainText('Betaalpoging verlopen');
 expiredAttempt=false;
 await dialog.getByRole('button',{name:'Factuur versturen',exact:true}).evaluate(button=>{(button as HTMLButtonElement).click();(button as HTMLButtonElement).click();});
 await expect(dialog.getByRole('alert')).toBeVisible();expect(commands).toHaveLength(1);
 const first=commands[0];expect(first).toMatchObject({sourceKind:'sponsors',sourceId:sponsorId,action:'send'});expect(first.operationId).toMatch(/^[a-f0-9-]{36}$/);
 await dialog.getByRole('button',{name:'Dezelfde aanvraag herstellen',exact:true}).click();
 await expect(dialog).toContainText('De verzending wordt verwerkt');
 await expect(dialog.getByRole('button',{name:'Verzending wordt verwerkt',exact:true})).toBeDisabled();
 expect(commands).toHaveLength(2);expect(commands[1]).toEqual(first);
 await expect(dialog).toHaveCount(0,{timeout:10000});
 const sponsorToast=page.locator('.sponsor-workspace-notice');await expect(sponsorToast).toHaveText(`Factuur ${sponsorInvoice.number} is verstuurd.`);await expect(sponsorToast).toHaveCount(1);
 expect(queuedReads).toBeGreaterThanOrEqual(2);
 const sponsorRow=page.getByRole('row').filter({hasText:sponsorInvoice.number});
 await sponsorRow.getByRole('button',{name:'Factuur versturen',exact:true}).click();dialog=page.getByRole('dialog',{name:'Factuur versturen',exact:true});
 await dialog.getByRole('button',{name:'Opnieuw versturen',exact:true}).evaluate(button=>{(button as HTMLButtonElement).click();(button as HTMLButtonElement).click();});
 await expect.poll(()=>commands.length).toBe(3);await expect(dialog).toHaveCount(0);
 expect(commands[2]).toMatchObject({sourceKind:'sponsors',sourceId:sponsorId,action:'send'});expect(commands[2].operationId).not.toBe(first.operationId);
 nextOutcome='failed';queuedReads=0;
 await sponsorRow.getByRole('button',{name:'Factuur versturen',exact:true}).click();dialog=page.getByRole('dialog',{name:'Factuur versturen',exact:true});await dialog.getByRole('button',{name:'Opnieuw versturen',exact:true}).click();
 await expect(dialog.getByRole('alert')).toContainText('De factuurmail is niet verstuurd',{timeout:10000});await expect(dialog).toBeVisible();expect(commands).toHaveLength(4);
 const failed=deliveries.sponsors.find(row=>row.status==='failed')!;expect(failed).toBeTruthy();retryQueued=true;
 await dialog.getByRole('button',{name:'Dezelfde verzending proberen',exact:true}).click();await expect.poll(()=>commands.length).toBe(5);expect(commands[4]).toMatchObject({action:'retry',deliveryId:failed.id,sourceKind:'sponsors',sourceId:sponsorId});await expect(dialog.getByRole('alert')).toContainText('De factuurmail is niet verstuurd',{timeout:15000});await expect(dialog.getByRole('button',{name:'Opnieuw versturen',exact:true})).toBeEnabled();await expect(dialog).toBeVisible();
 retryQueued=false;nextOutcome='accepted';await dialog.getByRole('button',{name:'Dezelfde verzending proberen',exact:true}).click();await expect.poll(()=>commands.length).toBe(6);expect(commands[5]).toMatchObject({action:'retry',deliveryId:failed.id});await expect(dialog).toHaveCount(0);
 await page.getByRole('navigation',{name:'Clubbeheer'}).getByRole('button',{name:'Donateurs',exact:true}).click();
 await page.getByRole('navigation',{name:'Donateurs onderdelen'}).getByRole('button',{name:'Facturen',exact:false}).click();mode='test';
 const donorRow=page.getByRole('row').filter({hasText:donorInvoice.number});await donorRow.getByRole('button',{name:'Opnieuw versturen',exact:true}).click();dialog=page.getByRole('dialog',{name:'Factuur versturen',exact:true});
 await expect(dialog.getByRole('button',{name:'Opnieuw versturen',exact:true})).toBeDisabled();await expect(dialog).toContainText('Er staat nu een testomgeving ingesteld');expect(commands).toHaveLength(6);
 mode='live';await dialog.getByRole('button',{name:'Status verversen',exact:true}).click();await dialog.getByRole('button',{name:'Opnieuw versturen',exact:true}).click();
 await expect.poll(()=>commands.length).toBe(7);expect(commands[6]).toMatchObject({sourceKind:'donors',sourceId:donorId,action:'send'});await expect(dialog).toHaveCount(0);const donorToast=page.locator('.dc-manager .dd-toast');await expect(donorToast).toHaveText(`Factuur ${donorInvoice.number} is verstuurd.`);await expect(donorToast).toHaveAttribute('role','status');await expect(donorToast).toHaveCount(1);
 // The accepted POST is proof of sending even if a later GET would be unavailable.
 failStatusAfterDonorPost=false;await donorRow.getByRole('button',{name:'Opnieuw versturen',exact:true}).click();dialog=page.getByRole('dialog',{name:'Factuur versturen',exact:true});
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);await dialog.getByRole('button',{name:'Opnieuw versturen',exact:true}).scrollIntoViewIfNeeded();await expect(dialog.getByRole('button',{name:'Opnieuw versturen',exact:true})).toBeInViewport();mkdirSync('.runtime/sponsor-direct-signing',{recursive:true});await dialog.screenshot({path:'.runtime/sponsor-direct-signing/invoice-mail-ui-mobile.png',animations:'disabled'});
 donorInvoice.status='paid';await dialog.getByRole('button',{name:'Status verversen',exact:true}).click();await expect(dialog).toContainText('Deze factuur is betaald');await expect(dialog.getByRole('button',{name:'Opnieuw versturen',exact:true})).toBeDisabled();expect(commands).toHaveLength(7);
 donorInvoice.status='open';await dialog.getByRole('button',{name:'Status verversen',exact:true}).click();nextOutcome='pending';queuedReads=0;await dialog.getByRole('button',{name:'Opnieuw versturen',exact:true}).click();await expect(dialog).toContainText('De verzending wordt verwerkt');await expect(dialog).toBeVisible();expect(commands).toHaveLength(8);
 await page.goto('/beheer#sponsoring');await page.reload();await expect(page.getByRole('navigation',{name:'Sponsoring onderdelen'})).toBeVisible();const readsAfterNavigation=mailReads;await page.waitForTimeout(2500);expect(mailReads).toBe(readsAfterNavigation);expect(commands).toHaveLength(8);
});
