import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mollieWebhookUrl,safeMollieAttempt,readMollieInvoiceStatuses} from '../../lib/server/mollie-webhook-status';

const snapshotBytes=JSON.stringify({mode:'live',credentialBindingId:'private-binding',request:{metadata:{sourceId:'private-source'},webhookUrl:'https://example.invalid/api/sponsorship/payments/webhook'}});
const row={id:'attempt',status:'open',provider_id:'tr_fixture',checkout_url:'https://www.mollie.com/checkout/fixture',error_code:null,snapshot_bytes:snapshotBytes,snapshot_hash:createHash('sha256').update(snapshotBytes).digest('hex'),webhook_received_at:'2026-11-30T12:05:00+01:00',verified_at:new Date('2026-11-30T11:06:00Z'),provider_status:'open'};
test('payment status distinguishes received callback from authenticated provider verification and omits frozen metadata',()=>{
 const projected=safeMollieAttempt(row);
 assert.deepEqual(projected,{id:'attempt',status:'open',providerId:'tr_fixture',checkoutUrl:'https://www.mollie.com/checkout/fixture',errorCode:null,mode:'live',webhookReceivedAt:'2026-11-30T11:05:00.000Z',verifiedAt:'2026-11-30T11:06:00.000Z',providerStatus:'open'});
 assert.ok(!JSON.stringify(projected).includes('private-'));
 const receivedOnly=safeMollieAttempt({...row,verified_at:null,provider_status:null});assert.equal(receivedOnly.verifiedAt,'');assert.equal(receivedOnly.providerStatus,'');assert.ok(receivedOnly.webhookReceivedAt);
 const legacy=safeMollieAttempt({...row,webhook_received_at:null,verified_at:null,provider_status:null});assert.equal(legacy.webhookReceivedAt,'');assert.equal(legacy.verifiedAt,'');
});
test('status projection refuses tampered payment snapshots',()=>{
 assert.throws(()=>safeMollieAttempt({...row,snapshot_bytes:'{"mode":"test"}'}),(error:any)=>error.code==='payment-integrity');
});
test('a source-wide financial review hides checkout even when the latest individual attempt is open',()=>{
 const projected=safeMollieAttempt({...row,financial_review:true});assert.equal(projected.status,'review');assert.equal(projected.checkoutUrl,null);assert.equal(projected.errorCode,'financial-review-required');assert.equal(projected.providerStatus,'open');
});
test('recorded financial reasons survive transient API errors and remain safe status metadata',()=>{
 const projected=safeMollieAttempt({...row,status:'expired',error_code:'payment-uncertain',review_reason:'reversal'});
 assert.equal(projected.status,'review');assert.equal(projected.checkoutUrl,null);assert.equal(projected.reviewReason,'reversal');assert.equal(projected.errorCode,'financial-review-required');
 assert.ok(!JSON.stringify(projected).includes('private-'));
 const inherited=safeMollieAttempt({...row,financial_review:true,financial_review_reason:'attempt-conflict'});
 assert.equal(inherited.reviewReason,'attempt-conflict');assert.equal(inherited.checkoutUrl,null);
 assert.equal(safeMollieAttempt({...row,financial_review:true,financial_review_reason:'untrusted-reason'}).reviewReason,undefined);
 const oldConflict=safeMollieAttempt({...row,status:'expired',provider_status:'paid',error_code:'payment-uncertain'});
 assert.equal(oldConflict.status,'review');assert.equal(oldConflict.checkoutUrl,null);assert.equal(oldConflict.reviewReason,'attempt-conflict');
});
test('callback URL always points to the application receiver even when base URL has a path',()=>{
 assert.equal(mollieWebhookUrl('https://club.example.invalid/path?query=yes'),'https://club.example.invalid/api/sponsorship/payments/webhook');
});
test('an empty authorized invoice set does not query any other payments',async()=>{
 const query=()=>{throw Error('An empty projection must not query payments');};
 assert.deepEqual(await readMollieInvoiceStatuses(query,'live',{sponsors:[],donors:[]}),{});
});
