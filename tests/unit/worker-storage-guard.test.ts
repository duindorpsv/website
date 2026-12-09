import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createWorkerStorageGuard,workerStorageFingerprint} from '../../lib/server/worker-storage-guard';

test('worker storage checks run initially and at the exact TTL boundary, without extending cached success on reads',async()=>{
 let time=0,calls=0;
 const ready=createWorkerStorageGuard(async()=>{calls++;},()=> 'same-storage',{now:()=>time});
 await ready();assert.equal(calls,1);
 for(const at of [1,1000,9999]){time=at;await ready();}
 assert.equal(calls,1);
 time=10_000;await ready();assert.equal(calls,2);
 time=19_999;await ready();assert.equal(calls,2);
 time=20_000;await ready();assert.equal(calls,3);
});

test('concurrent callers await one full check and a late success starts a fresh bounded TTL',async()=>{
 let time=0,calls=0,finished=0;
 const deferred=Promise.withResolvers<void>();
 const ready=createWorkerStorageGuard(async()=>{calls++;await deferred.promise;},()=> 'same-storage',{now:()=>time});
 const first=ready().then(()=>{finished++;}),second=ready().then(()=>{finished++;});
 await Promise.resolve();assert.equal(calls,1);assert.equal(finished,0);
 time=30_000;deferred.resolve();await Promise.all([first,second]);assert.equal(finished,2);
 time=39_999;await ready();assert.equal(calls,1);
 time=40_000;await ready();assert.equal(calls,2);
});

test('failed and synchronously thrown refreshes discard prior success and never cache a retry delay',async()=>{
 let time=0,calls=0;
 const failure=new Error('private bucket verification failed');
 const ready=createWorkerStorageGuard(()=>{calls++;if(calls===2)throw failure;if(calls===3)return Promise.reject(failure);return Promise.resolve();},()=> 'same-storage',{now:()=>time});
 await ready();time=10_000;
 await assert.rejects(ready(),error=>error===failure);assert.equal(calls,2);
 await assert.rejects(ready(),error=>error===failure);assert.equal(calls,3);
 await ready();assert.equal(calls,4);
 await ready();assert.equal(calls,4);
});

test('a configuration change forces a new check and superseded in-flight checks cannot replace its success',async()=>{
 let key='old-storage',time=0,calls=0;
 const old=Promise.withResolvers<void>();
 const ready=createWorkerStorageGuard(async()=>{calls++;if(calls===1)await old.promise;},()=>key,{now:()=>time});
 const stale=ready();await Promise.resolve();assert.equal(calls,1);
 key='new-storage';time=100;await ready();assert.equal(calls,2);
 time=10_000;old.resolve();await stale;
 time=10_100;await ready();assert.equal(calls,3,'old completion must not renew the current configuration');
 key='old-storage';await ready();assert.equal(calls,4,'switching back never revives another configuration\'s cached success');
});

test('a configuration changed during a check is never cached against its earlier identity',async()=>{
 let key='old-storage',calls=0;
 const deferred=Promise.withResolvers<void>();
 const ready=createWorkerStorageGuard(async()=>{calls++;if(calls===1)await deferred.promise;},()=>key,{now:()=>0});
 const pending=ready();await Promise.resolve();key='new-storage';deferred.resolve();await pending;
 key='old-storage';await ready();assert.equal(calls,2);
});

test('concurrent failed checks reject all callers and permit an immediate fresh check',async()=>{
 let calls=0;
 const deferred=Promise.withResolvers<void>(),failure=new Error('private bucket verification failed');
 const ready=createWorkerStorageGuard(async()=>{calls++;if(calls===1)await deferred.promise;},()=> 'same-storage',{now:()=>0});
 const first=assert.rejects(ready(),error=>error===failure),second=assert.rejects(ready(),error=>error===failure);
 await Promise.resolve();assert.equal(calls,1);deferred.reject(failure);await Promise.all([first,second]);
 await ready();assert.equal(calls,2);
});

test('a backwards clock forces a fresh check and every guard instance starts unverified',async()=>{
 let time=100,calls=0;
 const check=async()=>{calls++;},options={now:()=>time};
 const first=createWorkerStorageGuard(check,()=> 'same-storage',options);
 await first();time=99;await first();assert.equal(calls,2);
 const replacement=createWorkerStorageGuard(check,()=> 'same-storage',options);await replacement();assert.equal(calls,3);
});

test('storage identity covers privacy mode, destination and credential rotations while retaining only a digest',()=>{
 const config={APP_ENV:'production',MEDIA_DRIVER:'s3',MEDIA_ROOT:'.runtime/media',S3_ENDPOINT:'https://storage.example.invalid',S3_REGION:'eu-test-1',S3_BUCKET:'private-fixture',S3_ACCESS_KEY_ID:'fixture-access-private-marker',S3_SECRET_ACCESS_KEY:'fixture-secret-private-marker'};
 const original=workerStorageFingerprint(config);assert.match(original,/^[a-f0-9]{64}$/);assert.equal(original.includes('private-marker'),false);
 for(const field of ['APP_ENV','S3_ENDPOINT','S3_REGION','S3_BUCKET','S3_ACCESS_KEY_ID','S3_SECRET_ACCESS_KEY'] as const)assert.notEqual(workerStorageFingerprint({...config,[field]:config[field]+'-changed'}),original,field);
 assert.equal(workerStorageFingerprint({...config,MEDIA_ROOT:'different-unused-path'}),original);
 const filesystem={...config,MEDIA_DRIVER:'filesystem'};
 assert.notEqual(workerStorageFingerprint(filesystem),original);
 assert.notEqual(workerStorageFingerprint({...filesystem,MEDIA_ROOT:'different-path'}),workerStorageFingerprint(filesystem));
});

test('unbounded and invalid cache TTLs are refused before any check can run',()=>{
 for(const ttlMs of [0,-1,NaN,Infinity,15_001])assert.throws(()=>createWorkerStorageGuard(async()=>{},()=> 'same-storage',{ttlMs}),TypeError);
});
