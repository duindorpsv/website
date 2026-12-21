import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import {sqlClient,closeDb} from '../../db';
import {databaseOptions} from '../../lib/server/database-config';
import {getAuth} from '../../lib/server/auth';
import {assertLocalSupabaseTests} from '../helpers/supabase-auth';
import {createMollieSettings,mollieCatalogFresh} from '../../lib/cms/mollie';
import {fetchMollieMaintenanceCatalog,refreshActiveMollieCatalog} from '../../lib/server/mollie-catalog-refresh';
import {fetchMollieCatalog,resolveMollieCredential,verifyMollieProfileKey} from '../../lib/server/mollie-provider';
import {saveMollieCredential} from '../../lib/server/mollie-credentials';
import {readMollieConfiguration,resolveMollieServerRoute} from '../../lib/server/mollie-settings';
import {CmsError} from '../../lib/server/errors';

assertLocalSupabaseTests();
const sql=sqlClient(),fixture=postgres(process.env.MIGRATION_DATABASE_URL||process.env.DATABASE_URL!,databaseOptions(1));after(async()=>{await closeDb();await fixture.end();});
const binding={clubId:'duindorpsv',organizationId:'org_refreshfixture',mode:'live',authMode:'advanced-token',credentialKind:'advanced-access-token',currentProfileId:'',scopes:['organizations.read','profiles.read','balances.read','payments.read','payments.write'],testmodeParameter:true};

test('worker refreshes only verified active Mollie metadata and preserves settings across failures and races',{timeout:120000},async t=>{
 const [saved]=await fixture`select * from cms_records where id='site-mollie'`,stored=await fixture`select * from cms_mollie_credentials`,oldToken=process.env.MOLLIE_LIVE_TOKEN,oldBinding=process.env.MOLLIE_LIVE_BINDING;
 process.env.MOLLIE_LIVE_TOKEN='live-refresh-fixture-token-not-a-real-secret';process.env.MOLLIE_LIVE_BINDING=JSON.stringify(binding);
 t.after(async()=>{
  if(oldToken===undefined)delete process.env.MOLLIE_LIVE_TOKEN;else process.env.MOLLIE_LIVE_TOKEN=oldToken;
  if(oldBinding===undefined)delete process.env.MOLLIE_LIVE_BINDING;else process.env.MOLLIE_LIVE_BINDING=oldBinding;
  await fixture`delete from cms_records where id='site-mollie'`;if(saved)await fixture`insert into cms_records ${fixture(saved)}`;
  await fixture`delete from cms_mollie_credentials`;for(const row of stored)await fixture`insert into cms_mollie_credentials ${fixture(row)}`;
 });
 await fixture`delete from cms_mollie_credentials`;
 const credential=resolveMollieCredential('live'),baseline=createMollieSettings(),oldStamp=new Date(Date.now()-30*3600000).toISOString();baseline.mode='live';
 const env=baseline.environments.live;env.credentialReference='MOLLIE_LIVE_TOKEN';env.paymentsEnabled=true;
 env.catalog={source:'provider',organizationId:credential.binding.organizationId,bindingId:credential.binding.id,fetchedAt:oldStamp,profiles:[{id:'pfl_refreshfixture',name:'Fictief betaalprofiel',website:'https://example.invalid',status:'verified',mode:'live',canReceivePayments:true,readinessCheckedAt:oldStamp}],balances:[{id:'bal_refreshfixture',description:'Fictieve EUR-balans',currency:'EUR',status:'active',mode:'live'}],links:[{profileId:'pfl_refreshfixture',balanceId:'bal_refreshfixture',verifiedBy:'manual',verifiedAt:oldStamp,evidence:'Fictieve, eerder bevestigde profiel-balansregistratie'}]};
 env.streams[0]={...env.streams[0],enabled:true,profileId:'pfl_refreshfixture',referencePrefix:'SPONSOR'};
 env.streams[1]={...env.streams[1],enabled:false,profileId:'pfl_refreshfixture',referencePrefix:'DONOR'};
 async function save(settings=baseline,version=13){await sql`insert into cms_records(id,module,title,draft,version) values ('site-mollie','mollieSettings','Fictieve automatische controle',${sql.json(settings as any)},${version}) on conflict(id) do update set draft=excluded.draft,version=excluded.version,deleted_at=null`;}
 let calls=0;
 const fetcher:typeof fetch=async(input,init)=>{
  calls++;assert.equal(init?.method,'GET','Maintenance cannot create a payment');
  const url=new URL(String(input));assert.equal(url.origin,'https://api.mollie.com');
  if(url.pathname==='/v2/organizations/me')return Response.json({resource:'organization',id:binding.organizationId});
  if(url.pathname==='/v2/profiles')return Response.json({_embedded:{profiles:[{resource:'profile',id:'pfl_refreshfixture',name:'Vernieuwd fictief betaalprofiel',website:'https://example.invalid',status:'verified',mode:'live'}]},_links:{next:null}});
  if(url.pathname==='/v2/balances')return Response.json({_embedded:{balances:[{resource:'balance',id:'bal_refreshfixture',description:'Vernieuwde fictieve balans',currency:'EUR',status:'active',mode:'live'}]},_links:{next:null}});
  if(url.pathname==='/v2/methods')return Response.json({_embedded:{methods:[{id:'ideal',status:'activated'}]}});
  throw Error('Unexpected refresh fixture path');
 };
 const fetchCatalog=(value:Parameters<typeof fetchMollieCatalog>[0])=>fetchMollieCatalog(value,fetcher);
 await t.test('stale connected live routes recover without reconnecting or altering activation, streams and manual evidence',async()=>{
  await save();await assert.rejects(resolveMollieServerRoute('sponsors','live'),(error:any)=>error.code==='mollie-route-unavailable');
  const [before]=await sql`select count(*)::int as count from cms_audit where action='mollie-catalog-refreshed'`;
  assert.equal(await refreshActiveMollieCatalog({fetchCatalog}),true);assert.equal(calls,4);
  const current=await readMollieConfiguration();assert.equal(current.version,14);assert.equal(mollieCatalogFresh(current.settings.environments.live.catalog),true);
  assert.deepEqual(current.settings.environments.live.streams,env.streams);assert.equal(current.settings.environments.live.paymentsEnabled,true);assert.deepEqual(current.settings.environments.test,baseline.environments.test);
  assert.deepEqual(current.settings.environments.live.catalog.links,env.catalog.links);assert.equal((await resolveMollieServerRoute('sponsors','live')).route.available,true);
  const [audit]=await sql`select actor_id,metadata from cms_audit where action='mollie-catalog-refreshed' order by created_at desc limit 1`,[after]=await sql`select count(*)::int as count from cms_audit where action='mollie-catalog-refreshed'`;
  assert.equal(after.count,before.count+1);assert.equal(audit.actor_id,null);assert.deepEqual(audit.metadata,{mode:'live',version:14});
  assert.equal(await refreshActiveMollieCatalog({fetchCatalog}),false);assert.equal(calls,4);
 });
 await t.test('disabled or inactive environments and fresh metadata perform no provider calls or writes',async()=>{
  const variants=[structuredClone(baseline),structuredClone(baseline),structuredClone(baseline)];
  variants[0].environments.live.paymentsEnabled=false;variants[1].mode='test';variants[2].environments.live.catalog.fetchedAt=new Date().toISOString();
  for(const settings of variants){await save(settings);const before=await readMollieConfiguration(),count=calls;assert.equal(await refreshActiveMollieCatalog({fetchCatalog}),false);assert.equal(calls,count);assert.deepEqual(await readMollieConfiguration(),before);}
 });
 await t.test('provider outage retains the complete old catalog and its expired execution check',async()=>{
  await save();const before=await readMollieConfiguration();
  await assert.rejects(refreshActiveMollieCatalog({fetchCatalog:async()=>{throw new CmsError('mollie-unreachable','Fictieve storing',502);}}),(error:any)=>error.code==='mollie-unreachable');
  assert.deepEqual(await readMollieConfiguration(),before);await assert.rejects(resolveMollieServerRoute('sponsors','live'));
 });
 await t.test('explicit disabling or another settings save during provider GETs wins over maintenance',async()=>{
  for(const disable of [true,false]){
   await save();const changed=structuredClone(baseline);changed.environments.live.paymentsEnabled=!disable;changed.environments.live.streams[0].referencePrefix='BEWAARD';
   assert.equal(await refreshActiveMollieCatalog({fetchCatalog:async value=>{const catalog=await fetchCatalog(value);await save(changed,14);return catalog;}}),false);
   const current=await readMollieConfiguration();assert.equal(current.version,14);assert.deepEqual(current.settings,changed);
  }
 });
 await t.test('credential rotation during provider GETs never publishes the former account catalog',async()=>{
  await save();const token=process.env.MOLLIE_LIVE_TOKEN;
  try{
   assert.equal(await refreshActiveMollieCatalog({fetchCatalog:async value=>{const catalog=await fetchCatalog(value);process.env.MOLLIE_LIVE_TOKEN='live-rotated-refresh-fixture-not-a-real-secret';return catalog;}}),false);
   const [stored]=await sql`select draft,version from cms_records where id='site-mollie'`;assert.equal(stored.version,13);assert.deepEqual(stored.draft,baseline);
   const current=await readMollieConfiguration();assert.equal(current.settings.environments.live.paymentsEnabled,false);assert.equal(current.settings.environments.live.catalog.source,'none');
  }finally{process.env.MOLLIE_LIVE_TOKEN=token;}
 });
 await t.test('simultaneous worker scans commit one update and cannot overwrite each other',async()=>{
  await save();let arrived=0,release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  const concurrent=async(value:Parameters<typeof fetchMollieCatalog>[0])=>{const catalog=await fetchCatalog(value);if(++arrived===2)release();await gate;return catalog;};
  const results=await Promise.all([refreshActiveMollieCatalog({fetchCatalog:concurrent}),refreshActiveMollieCatalog({fetchCatalog:concurrent})]);
  assert.deepEqual(results.sort(),[false,true]);assert.equal((await readMollieConfiguration()).version,14);
 });
 await t.test('future fetched metadata cannot extend execution without a real valid provider refresh',async()=>{
  const settings=structuredClone(baseline);settings.environments.live.catalog.fetchedAt=new Date(Date.now()+3600000).toISOString();await save(settings);
  await assert.rejects(resolveMollieServerRoute('sponsors','live'));
  await assert.rejects(refreshActiveMollieCatalog({fetchCatalog:async value=>({...await fetchCatalog(value),fetchedAt:new Date(Date.now()+3600000).toISOString()})}),(error:any)=>error.code==='mollie-refresh-invalid');
  assert.deepEqual((await readMollieConfiguration()).settings,settings);
  assert.equal(await refreshActiveMollieCatalog({fetchCatalog}),true);assert.equal((await resolveMollieServerRoute('sponsors','live')).route.available,true);
 });
 await t.test('stored profile keys recover through only their own profile and methods without organization or balance access',async()=>{
  const paths:string[]=[],profileFetcher:typeof fetch=async(input,init)=>{
   const url=new URL(String(input));assert.equal(url.origin,'https://api.mollie.com');assert.equal(init?.method,'GET');assert.equal(url.searchParams.has('profileId'),false);assert.equal(url.searchParams.has('testmode'),false);paths.push(url.pathname);
   if(url.pathname==='/v2/profiles/me')return Response.json({resource:'profile',id:'pfl_storedrefresh',name:'Fictief opgeslagen profiel',website:'https://example.invalid',status:'verified',mode:'live'});
   assert.equal(url.pathname,'/v2/methods');return Response.json({_embedded:{methods:[{id:'ideal'}]}});
  };
  const verified=await verifyMollieProfileKey('live','live_abcdefghijklmnopqrstuvwxyz654321',profileFetcher),settings=createMollieSettings();settings.mode='live';
  const profileEnv=settings.environments.live;Object.assign(profileEnv,{paymentsEnabled:true,authMode:'profile-api-key',credentialReference:'stored-api-key',currentProfileId:verified.credential.binding.currentProfileId,catalog:{...verified.catalog,fetchedAt:oldStamp}});
  profileEnv.streams=profileEnv.streams.map(stream=>({...stream,profileId:'pfl_storedrefresh',enabled:stream.code==='sponsors'}));
  const {user}=await getAuth().api.createUser({body:{email:'mollie-refresh-'+crypto.randomUUID()+'@example.invalid',name:'Fictieve sleutelbeheerder',password:crypto.randomUUID()+crypto.randomUUID()}});
  await sql.begin(async tx=>saveMollieCredential(tx,verified.credential,user.id));await save(settings);
  const before=await readMollieConfiguration(),deadline=new AbortController();
  await assert.rejects(refreshActiveMollieCatalog({fetchCatalog:value=>fetchMollieMaintenanceCatalog(value,async(input,init)=>{init?.signal?.throwIfAborted();const response=await profileFetcher(input,init);deadline.abort();return response;},deadline.signal)}),(error:any)=>error.code==='mollie-unreachable');
  assert.deepEqual(await readMollieConfiguration(),before,'A total maintenance timeout cannot publish partial profile metadata');
  paths.length=0;await assert.rejects(resolveMollieServerRoute('sponsors','live'));
  assert.equal(await refreshActiveMollieCatalog({fetchCatalog:value=>fetchMollieCatalog(value,profileFetcher)}),true);
  assert.deepEqual(paths,['/v2/profiles/me','/v2/methods']);
  const current=await readMollieConfiguration();assert.deepEqual(current.settings.environments.live.streams,profileEnv.streams);assert.equal(current.settings.environments.live.paymentsEnabled,true);assert.equal(current.settings.environments.live.catalog.organizationId,'');assert.deepEqual(current.settings.environments.live.catalog.balances,[]);assert.deepEqual(current.settings.environments.live.catalog.links,[]);assert.equal((await resolveMollieServerRoute('sponsors','live')).route.available,true);
 });
});
