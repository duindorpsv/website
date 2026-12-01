import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMollieSettings} from '../../lib/cms/mollie';
import {fetchMollieMaintenanceCatalog,mollieCatalogRefreshDue} from '../../lib/server/mollie-catalog-refresh';
import type {MollieCredential} from '../../lib/server/mollie-provider';

const now=Date.parse('2026-12-01T12:00:00Z');
function settings(age:number){
 const settings=createMollieSettings();settings.mode='live';
 Object.assign(settings.environments.live,{paymentsEnabled:true,catalog:{...settings.environments.live.catalog,source:'provider',bindingId:'fixture-binding',fetchedAt:new Date(now-age).toISOString()}});
 return settings;
}
test('active payment metadata is renewed halfway through its 24-hour execution limit',()=>{
 assert.equal(mollieCatalogRefreshDue(settings(12*3600000-1),now),false);
 for(const age of [12*3600000,24*3600000,48*3600000,-600000])assert.equal(mollieCatalogRefreshDue(settings(age),now),true);
 const invalid=settings(0);invalid.environments.live.catalog.fetchedAt='invalid';assert.equal(mollieCatalogRefreshDue(invalid,now),true);
});
test('maintenance never activates disabled, unconnected or inactive payment environments',()=>{
 const disabled=settings(48*3600000);disabled.environments.live.paymentsEnabled=false;assert.equal(mollieCatalogRefreshDue(disabled,now),false);
 const unconnected=settings(48*3600000);unconnected.environments.live.catalog.source='none';assert.equal(mollieCatalogRefreshDue(unconnected,now),false);
 const unbound=settings(48*3600000);unbound.environments.live.catalog.bindingId='';assert.equal(mollieCatalogRefreshDue(unbound,now),false);
 const inactive=settings(48*3600000);inactive.mode='test';assert.equal(mollieCatalogRefreshDue(inactive,now),false);
});
test('one maintenance deadline aborts every provider request and rejects an unfinished catalog',async()=>{
 const credential:MollieCredential={token:'live_fixtureOnlyNotARealSecret',binding:{id:'fixture',clubId:'duindorpsv',organizationId:'',mode:'live',authMode:'profile-api-key',credentialKind:'profile-api-key',currentProfileId:'pfl_fixture',scopes:['payments.read','payments.write'],testmodeParameter:false}};
 const deadline=new AbortController(),signals:AbortSignal[]=[];let methodStarted!:()=>void;const started=new Promise<void>(resolve=>{methodStarted=resolve;});
 const pending=fetchMollieMaintenanceCatalog(credential,async(input,init)=>{
  assert.ok(init?.signal);signals.push(init.signal);assert.notEqual(init.signal,deadline.signal,'The request timeout remains combined with the overall deadline');
  if(new URL(String(input)).pathname==='/v2/profiles/me')return Response.json({resource:'profile',id:'pfl_fixture',name:'Fictief profiel',website:'',mode:'live',status:'verified'});
  assert.equal(new URL(String(input)).pathname,'/v2/methods');methodStarted();
  return new Promise<Response>((_resolve,reject)=>init.signal!.addEventListener('abort',()=>reject(init.signal!.reason),{once:true}));
 },deadline.signal);
 const rejected=assert.rejects(pending,(error:any)=>error.code==='mollie-unreachable');await started;deadline.abort();await rejected;
 assert.equal(signals.length,2);assert.ok(signals.every(signal=>signal.aborted));
});
