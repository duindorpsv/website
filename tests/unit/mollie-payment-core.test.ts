import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mollieAmount,sourceStream,mollieCreateBody,molliePaymentRequest,performMollieCreate,retrieveMolliePayment,verifyMolliePayment,type MollieAttemptSnapshot} from '../../lib/server/mollie-payment-core';
import type {MollieCredential} from '../../lib/server/mollie-provider';
const credential:MollieCredential={token:'live-fixture-credential-never-used',binding:{id:'binding-live',clubId:'duindorpsv',organizationId:'org_fixture',mode:'live',authMode:'advanced-token',credentialKind:'oauth',currentProfileId:'',scopes:['payments.read','payments.write'],testmodeParameter:true}};
const frozen:Omit<MollieAttemptSnapshot,'request'>={id:'attempt-fixture',source:{kind:'donors',id:'invoice-fixture',number:'D-2026-001',amountCents:1001},clubId:'duindorpsv',organizationId:'org_fixture',mode:'live',streamCode:'donations',profileId:'pfl_fixture',expectedBalanceId:'bal_fixture',linkVerification:'manual',linkVerifiedAt:'2026-11-06T00:00:00Z',catalogFetchedAt:'2026-11-06T00:00:00Z',configVersion:3,configHash:'config-fixture',credentialBindingId:'binding-live',idempotencyKey:'duindorp-fixture',reference:'DON · D-2026-001',createdAt:new Date().toISOString()};
const attempt=():MollieAttemptSnapshot=>({...structuredClone(frozen),request:mollieCreateBody(frozen,credential,'https://example.invalid')});
const payment=()=>({id:'tr_fixture',profileId:'pfl_fixture',mode:'live',amount:{currency:'EUR',value:'10.01'},metadata:attempt().request.metadata as Record<string,string>,status:'paid',_embedded:{refunds:[],chargebacks:[]}});
test('payment amounts use exact integer decimal conversion and streams follow the financial source',()=>{
 assert.equal(mollieAmount(1),'0.01');assert.equal(mollieAmount(1001),'10.01');assert.equal(mollieAmount(Number.MAX_SAFE_INTEGER),'90071992547409.91');
 for(const value of [0,-1,0.1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>mollieAmount(value));
 assert.equal(sourceStream('donors'),'donations');assert.equal(sourceStream('sponsors'),'sponsors');
});
test('ordinary payment create uses profile routing, never a balance destination',()=>{
 const body=attempt().request;assert.equal(body.profileId,'pfl_fixture');assert.equal(body.testmode,false);assert.equal('balanceId' in body,false);assert.equal(JSON.stringify(body).includes('bal_fixture'),false);
 const bound={token:'live_profile_fixture',binding:{...credential.binding,authMode:'profile-api-key' as const,credentialKind:'profile-api-key' as const,currentProfileId:'pfl_fixture',testmodeParameter:false}};
 const profileBody=mollieCreateBody(frozen,bound,'https://example.invalid');assert.equal('profileId' in profileBody,false);assert.equal('testmode' in profileBody,false);
 const modeBound={...credential,binding:{...credential.binding,testmodeParameter:false}};assert.equal('testmode' in mollieCreateBody(frozen,modeBound,'https://example.invalid'),false);
 assert.throws(()=>mollieCreateBody(frozen,{...bound,binding:{...bound.binding,currentProfileId:'pfl_other'}},'https://example.invalid'));
});
test('a timed-out create retries exactly the same body and provider idempotency key',async()=>{
 const calls:RequestInit[]=[],snapshot=attempt();let call=0;
 const transport:typeof fetch=async(url,init)=>{assert.equal(url,'https://api.mollie.com/v2/payments');calls.push(init!);if(++call===1)throw Error('synthetic timeout');return Response.json({id:'tr_fixture'});};
 await assert.rejects(performMollieCreate(snapshot,credential,transport),(error:any)=>error.code==='payment-uncertain');
 assert.equal((await performMollieCreate(snapshot,credential,transport)).id,'tr_fixture');assert.equal(calls[0].body,calls[1].body);assert.deepEqual(calls[0].headers,calls[1].headers);assert.equal((calls[0].headers as any)['Idempotency-Key'],snapshot.idempotencyKey);
 assert.equal(snapshot.credentialBindingId,'binding-live');assert.equal(snapshot.expectedBalanceId,'bal_fixture');
});
test('credential rotation and all provider identity mismatches fail closed',()=>{
 const original=payment();for(const change of [{id:'tr_other'},{mode:'test'},{profileId:'pfl_other'},{amount:{currency:'USD',value:'10.01'}},{amount:{currency:'EUR',value:'10.02'}},{metadata:{...original.metadata,sourceId:'other'}},{metadata:{...original.metadata,streamCode:'sponsors'}},{metadata:{...original.metadata,reference:'other'}},{metadata:{...original.metadata,mode:'test'}},{metadata:{...original.metadata,attemptId:'other'}}])assert.throws(()=>verifyMolliePayment(attempt(),credential,{...original,...change},'tr_fixture'));
 for(const change of [{id:'rotated'},{organizationId:'org_other'},{clubId:'other'},{mode:'test'}])assert.throws(()=>verifyMolliePayment(attempt(),{...credential,binding:{...credential.binding,...change} as any},original,'tr_fixture'));
});
test('only verified full live payments settle; refunds, chargebacks and missing evidence require review',()=>{
 assert.deepEqual(verifyMolliePayment(attempt(),credential,payment(),'tr_fixture'),{status:'paid',settle:true,review:false});
 for(const change of [{amountRefunded:{currency:'EUR',value:'0.01'}},{amountChargedBack:{currency:'EUR',value:'1.00'}},{_embedded:undefined},{_embedded:{refunds:[{id:'re_fixture'}],chargebacks:[]}},{_embedded:{refunds:[],chargebacks:[{id:'chb_fixture'}]}}])assert.equal(verifyMolliePayment(attempt(),credential,{...payment(),...change},'tr_fixture').review,true);
 for(const status of ['open','pending','authorized','failed','canceled','expired'])assert.equal(verifyMolliePayment(attempt(),credential,{...payment(),status},'tr_fixture').settle,false);
});

test('verified test payments retain their paid status without settling the real financial source',()=>{
 const testCredential={...credential,token:'test-fixture-credential-never-used',binding:{...credential.binding,id:'binding-test',mode:'test' as const}};
 const testFrozen={...structuredClone(frozen),mode:'test' as const,credentialBindingId:'binding-test'};
 const testAttempt={...testFrozen,request:mollieCreateBody(testFrozen,testCredential,'https://example.invalid')};
 const testPayment={...payment(),mode:'test',metadata:testAttempt.request.metadata};
 assert.deepEqual(verifyMolliePayment(testAttempt,testCredential,testPayment,'tr_fixture'),{status:'paid',settle:false,review:false});
 assert.equal(testAttempt.request.testmode,true);
});

test('expired provider idempotency window requires reconciliation without another create',async()=>{
 let called=false;const old={...attempt(),createdAt:new Date(Date.now()-56*60_000).toISOString()};
 await assert.rejects(performMollieCreate(old,credential,async()=>{called=true;return Response.json({id:'tr_duplicate'});}),(error:any)=>error.code==='payment-reconciliation');assert.equal(called,false);
});

const evidenceCredential:MollieCredential={...credential,binding:{...credential.binding,scopes:[...credential.binding.scopes,'refunds.read']}};
type ReversalKind='refunds'|'chargebacks';
const collection=(kind:ReversalKind,items:unknown[]=[])=>({count:items.length,_embedded:{[kind]:items},_links:{next:null}});
const unavailable=(error:any)=>error.code==='payment-evidence-unavailable'&&error.status===503;

test('omitted paid embeds require explicit zero collections, fetched concurrently using fixed GET routes',async()=>{
 const calls:string[]=[],original={...payment(),_embedded:undefined};let active=0,maximum=0;
 const transport:typeof fetch=async(url,init)=>{
  const parsed=new URL(String(url));calls.push(parsed.pathname+parsed.search);
  assert.equal(parsed.origin,'https://api.mollie.com');assert.equal(init?.method,'GET');assert.equal(init?.cache,'no-store');assert.equal(init?.redirect,'error');assert.equal(init?.body,undefined);
  if(parsed.pathname==='/v2/payments/tr_fixture')return Response.json(original);
  maximum=Math.max(maximum,++active);await new Promise(resolve=>setTimeout(resolve,5));active--;
  return Response.json(collection(parsed.pathname.endsWith('/refunds')?'refunds':'chargebacks'));
 };
 const result=await retrieveMolliePayment(attempt(),evidenceCredential,'tr_fixture',transport);
 assert.deepEqual(calls,['/v2/payments/tr_fixture?embed=refunds,chargebacks','/v2/payments/tr_fixture/refunds?limit=1','/v2/payments/tr_fixture/chargebacks?limit=1']);
 assert.equal(maximum,2);assert.equal(original._embedded,undefined);assert.deepEqual(result._embedded,{refunds:[],chargebacks:[]});
 assert.deepEqual(verifyMolliePayment(attempt(),evidenceCredential,result,'tr_fixture'),{status:'paid',settle:true,review:false});
});

test('complete paid embeds and non-paid statuses need no extra provider calls',async()=>{
 for(const status of ['paid','open','pending','authorized','failed','canceled','expired']){
  let calls=0;const original={...payment(),status,...(status==='paid'?{}:{_embedded:undefined})};
  const result=await retrieveMolliePayment(attempt(),credential,'tr_fixture',async()=>{calls++;return Response.json(original);},status!=='paid');
  assert.equal(calls,1);assert.deepEqual(result,original._embedded===undefined?JSON.parse(JSON.stringify(original)):original);
 }
});

test('only missing paid relations are probed, while refund and chargeback evidence remain review outcomes',async()=>{
 for(const kind of ['refunds','chargebacks'] as const){
  const other=kind==='refunds'?'chargebacks':'refunds',calls:string[]=[];
  const original={...payment(),_embedded:{[other]:[]}};
  const result=await retrieveMolliePayment(attempt(),evidenceCredential,'tr_fixture',async(url)=>{
   const path=new URL(String(url)).pathname;calls.push(path);
   return Response.json(path==='/v2/payments/tr_fixture'?original:collection(kind,[{id:kind==='refunds'?'re_fixture':'chb_fixture',paymentId:'tr_fixture'}]));
  });
  assert.deepEqual(calls,['/v2/payments/tr_fixture',`/v2/payments/tr_fixture/${kind}`]);
  assert.deepEqual(verifyMolliePayment(attempt(),evidenceCredential,result,'tr_fixture'),{status:'paid',settle:false,review:true});
 }
});

test('forced evidence checks both collections and never erase an already observed reversal',async()=>{
 for(const reversal of [false,true]){
  const original={...payment(),...(reversal?{_embedded:{refunds:[{id:'re_fixture'}],chargebacks:[]}}:{})},calls:string[]=[];
  const result=await retrieveMolliePayment(attempt(),evidenceCredential,'tr_fixture',async(url)=>{
   const path=new URL(String(url)).pathname;calls.push(path);
   return Response.json(path==='/v2/payments/tr_fixture'?original:collection(path.endsWith('/refunds')?'refunds':'chargebacks'));
  },true);
  assert.equal(calls.length,3);assert.equal(result._embedded.refunds.length,reversal?1:0);
  assert.equal(verifyMolliePayment(attempt(),evidenceCredential,result,'tr_fixture').settle,!reversal);
 }
 const original={...payment(),amountRefunded:{currency:'EUR',value:'0.01'}};
 const result=await retrieveMolliePayment(attempt(),evidenceCredential,'tr_fixture',async(url)=>Response.json(new URL(String(url)).pathname==='/v2/payments/tr_fixture'?original:collection(new URL(String(url)).pathname.endsWith('/refunds')?'refunds':'chargebacks')),true);
 assert.equal(verifyMolliePayment(attempt(),evidenceCredential,result,'tr_fixture').review,true);
});

test('malformed, incomplete or contradictory collection evidence never permits settlement or pagination',async()=>{
 const cases=[null,[],{},collection('chargebacks'),{...collection('refunds'),count:'0'},{...collection('refunds'),count:-1},{...collection('refunds'),count:0.5},{...collection('refunds'),count:1},{...collection('refunds'),_links:undefined},{...collection('refunds'),_links:[]},{...collection('refunds'),_links:{next:{href:'https://outside.invalid/secret'}}},collection('refunds',[null]),collection('refunds',[{paymentId:'tr_other'}]),collection('refunds',[{id:'re_one'},{id:'re_two'}])];
 for(const malformed of cases){
  const calls:string[]=[];
  await assert.rejects(retrieveMolliePayment(attempt(),evidenceCredential,'tr_fixture',async(url)=>{
   const parsed=new URL(String(url));assert.equal(parsed.origin,'https://api.mollie.com');calls.push(parsed.pathname);
   return Response.json(parsed.pathname==='/v2/payments/tr_fixture'?{...payment(),_embedded:undefined}:parsed.pathname.endsWith('/refunds')?malformed:collection('chargebacks'));
  }),unavailable);
  assert.equal(calls.length,3);
 }
});

test('collection HTTP failures, invalid JSON and network failures remain retryable without payment data in errors',async()=>{
 const failures=[()=>new Response('provider detail must stay private',{status:403}),()=>new Response('busy',{status:429}),()=>new Response('unavailable',{status:500}),()=>new Response('invalid json',{status:200}),()=>{throw Error('private transport detail');}];
 for(const failure of failures){
  await assert.rejects(retrieveMolliePayment(attempt(),evidenceCredential,'tr_fixture',async(url)=>{
   const path=new URL(String(url)).pathname;
   if(path==='/v2/payments/tr_fixture')return Response.json({...payment(),_embedded:undefined});
   return path.endsWith('/refunds')?failure():Response.json(collection('chargebacks'));
  }),(error:any)=>unavailable(error)&&!error.message.includes('private')&&!error.message.includes('provider detail'));
 }
});

test('payment identity mismatches and invalid IDs cannot trigger related-resource requests',async()=>{
 for(const change of [{id:'tr_other'},{profileId:'pfl_other'},{mode:'test'},{amount:{currency:'EUR',value:'10.02'}},{metadata:{...payment().metadata,attemptId:'other'}}]){
  let calls=0;
  await assert.rejects(retrieveMolliePayment(attempt(),evidenceCredential,'tr_fixture',async()=>{calls++;return Response.json({...payment(),_embedded:undefined,...change});}),(error:any)=>error.code==='payment-mismatch');
  assert.equal(calls,1);
 }
 for(const providerId of ['tr_fixture/refunds','https://outside.invalid/tr_fixture','tr_fixture?embed=refunds','']){
  await assert.rejects(retrieveMolliePayment(attempt(),evidenceCredential,providerId,async()=>assert.fail('Invalid IDs must not reach Mollie')),(error:any)=>error.code==='payment-id');
 }
});

test('related-resource routes only allow bounded fixed GET requests and their documented read scopes',async()=>{
 const denied=[['/v2/payments/tr_fixture/refunds?limit=1','POST'],['/v2/payments/tr_fixture/chargebacks?limit=1','DELETE'],['/v2/payments/tr_fixture','PATCH'],['/v2/payments/tr_fixture/refunds?limit=2','GET'],['/v2/payments/tr_fixture/refunds?limit=1&from=re_fixture','GET'],['https://outside.invalid/v2/payments/tr_fixture/refunds?limit=1','GET'],['/v2/payments/tr_fixture/refunds?limit=1&testmode=true','GET']];
 for(const [path,method] of denied)await assert.rejects(molliePaymentRequest(evidenceCredential,path,{method},async()=>assert.fail('Invalid requests must not reach Mollie')),(error:any)=>error.code==='payment-path');
 await assert.rejects(molliePaymentRequest(evidenceCredential,'/v2/payments/tr_fixture/refunds?limit=1',{method:'GET',body:'{}'},async()=>assert.fail('GET bodies are forbidden')),(error:any)=>error.code==='payment-path');
 let calls=0;
 await assert.rejects(retrieveMolliePayment(attempt(),credential,'tr_fixture',async()=>{calls++;return Response.json({...payment(),_embedded:undefined});}),(error:any)=>error.code==='payment-scope'&&error.status===403);assert.equal(calls,1);
 const refundOnly={...evidenceCredential,binding:{...evidenceCredential.binding,scopes:['refunds.read']}};
 await assert.rejects(molliePaymentRequest(refundOnly,'/v2/payments/tr_fixture/chargebacks?limit=1',{},async()=>assert.fail('Chargebacks require payments.read')),(error:any)=>error.code==='payment-scope');
 const refunds=await molliePaymentRequest(refundOnly,'/v2/payments/tr_fixture/refunds?limit=1',{},async()=>Response.json(collection('refunds')));assert.equal(refunds.count,0);
});

test('collection testmode follows the original credential, never a profile API key or live environment',async()=>{
 for(const [mode,authMode,testmodeParameter] of [['live','advanced-token',true],['test','advanced-token',true],['test','advanced-token',false],['live','profile-api-key',false],['test','profile-api-key',false]] as const){
  const bound:MollieCredential={...evidenceCredential,binding:{...evidenceCredential.binding,mode,authMode,testmodeParameter}},snapshot={...attempt(),mode},urls:string[]=[];
  const result=await retrieveMolliePayment(snapshot,bound,'tr_fixture',async(url)=>{
   const parsed=new URL(String(url));urls.push(parsed.href);
   assert.equal(parsed.searchParams.get('testmode'),mode==='test'&&testmodeParameter?'true':null);
   if(parsed.pathname==='/v2/payments/tr_fixture')return Response.json({...payment(),mode,metadata:{...payment().metadata,mode},_embedded:undefined});
   return Response.json(collection(parsed.pathname.endsWith('/refunds')?'refunds':'chargebacks'));
  });
  assert.equal(urls.length,3);assert.equal(verifyMolliePayment(snapshot,bound,result,'tr_fixture').settle,mode==='live');
 }
});
