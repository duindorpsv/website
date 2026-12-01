import {test,expect} from '@playwright/test';

const token='9ad93456-6d10-4f4f-a53a-2efc0842dcc0.'+'A'.repeat(43),endpoint='**/api/sponsorship/invoice-payment';
const open={ok:true,invoice:{number:'F-TEST-204',totalCents:137500,status:'open'},payment:{status:'expired',canPay:true,reason:'Je kunt deze factuur nog betalen. We openen een actuele betaalpagina.'}};

for(const width of [1440,390])test(`invoice payment entry reads safely and starts only after a click (${width}px)`,async({page})=>{
 await page.setViewportSize({width,height:900});let reads=0,writes=0,checkoutRequests=0;
 await page.route(endpoint,async route=>{
  const request=route.request();expect(new URL(request.url()).search).toBe('');expect(request.headers()['x-invoice-payment-link']).toBe(token);
  if(request.method()==='POST'){writes++;expect(request.postDataJSON()).toEqual({action:'pay'});await route.fulfill({json:{ok:true,checkoutUrl:'https://www.mollie.com/checkout/select-method/local-invoice-fixture'}});}
  else{reads++;await route.fulfill({json:open});}
 });
 await page.route('https://www.mollie.com/checkout/select-method/local-invoice-fixture',async route=>{checkoutRequests++;expect(route.request().headers()['x-invoice-payment-link']).toBeUndefined();expect(route.request().headers().referer).toBeUndefined();await route.fulfill({contentType:'text/html',body:'<!doctype html><title>Local checkout fixture</title><p>Payment fixture</p>'});});
 await page.goto('/betaling/factuur#code='+token);
 const pay=page.getByRole('button',{name:'Veilig betalen via Mollie',exact:true});await expect(pay).toBeVisible();await expect(page.getByText('F-TEST-204',{exact:true})).toBeVisible();await expect(page.getByText('€ 1.375,00',{exact:true})).toBeVisible();
 await expect(page.locator('meta[name=referrer]')).toHaveAttribute('content','no-referrer');await expect(page.locator('meta[name=robots]')).toHaveAttribute('content',/noindex/);
 expect(await page.locator('body').innerHTML()).not.toContain(token);expect(writes).toBe(0);expect(checkoutRequests).toBe(0);expect(reads).toBeGreaterThan(0);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 await page.reload();await expect(pay).toBeVisible();expect(writes).toBe(0);
 await Promise.all([page.waitForURL('https://www.mollie.com/checkout/select-method/local-invoice-fixture'),pay.click()]);
 expect(writes).toBe(1);expect(checkoutRequests).toBe(1);
});

test('paid invoice cannot start a second payment, including when paid between opening and clicking',async({page})=>{
 let paid=false,writes=0;
 await page.route(endpoint,async route=>{
  if(route.request().method()==='POST'){writes++;paid=true;await route.fulfill({status:409,json:{code:'invoice-payment-paid',message:'Deze factuur is al betaald.'}});return;}
  await route.fulfill({json:paid?{...open,invoice:{...open.invoice,status:'paid'},payment:{status:'paid',canPay:false,reason:'Betaald'}}:open});
 });
 await page.goto('/betaling/factuur#code='+token);await page.getByRole('button',{name:'Veilig betalen via Mollie',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Deze factuur is betaald',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Veilig betalen via Mollie',exact:true})).toHaveCount(0);expect(writes).toBe(1);
 await page.reload();await expect(page.getByRole('heading',{name:'Deze factuur is betaald',exact:true})).toBeVisible();expect(writes).toBe(1);
});

test('missing capability makes no API call and a revoked capability cannot expose a payment',async({page})=>{
 let requests=0;await page.route(endpoint,async route=>{requests++;await route.fulfill({status:410,json:{code:'invoice-payment-link-invalid',message:'Ongeldige link'}});});
 await page.goto('/betaling/factuur');await expect(page.getByRole('main').getByRole('alert')).toContainText('Vraag de club om een nieuwe factuurmail');expect(requests).toBe(0);
 await page.goto('/betaling/factuur#code='+token);await expect(page.getByRole('main').getByRole('alert')).toContainText('Vraag de club om een nieuwe factuurmail');expect(requests).toBe(1);await expect(page.getByRole('button',{name:'Veilig betalen via Mollie',exact:true})).toHaveCount(0);
});
