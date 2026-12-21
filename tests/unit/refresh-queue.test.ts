import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRefreshQueue,startCompletionPolling} from '../../lib/cms/refresh-queue';

const deferred=()=>Promise.withResolvers<void>();
const flush=async()=>{for(let index=0;index<10;index++)await Promise.resolve();};

test('slow workspace GET coalesces an event burst and mutation reload waits for one later snapshot',async()=>{
 const gates:ReturnType<typeof deferred>[]=[],snapshots:number[]=[];
 let committed=1,visible=0,running=0,maxRunning=0;
 const queue=createRefreshQueue(async()=>{
  const gate=deferred(),snapshot=committed;gates.push(gate);snapshots.push(snapshot);
  maxRunning=Math.max(maxRunning,++running);await gate.promise;visible=snapshot;running--;
 });
 const initial=queue.refresh();await flush();
 const events=Array.from({length:80},()=>queue.refresh());
 assert.equal(gates.length,1,'focus/SSE events must share the slow GET');
 committed=2;let readAfterMutation=false;
 const afterMutation=queue.refresh(true).then(()=>{readAfterMutation=true;assert.equal(visible,2);});
 queue.refresh(true);queue.refresh(true);
 gates[0].resolve();await flush();
 assert.deepEqual(snapshots,[1,2]);assert.equal(readAfterMutation,false,'the pre-mutation snapshot must not finish reload');
 gates[1].resolve();await Promise.all([initial,afterMutation,...events]);
 assert.equal(readAfterMutation,true);assert.equal(gates.length,2);assert.equal(maxRunning,1);
});

test('a scope change aborts its old GET, discards queued follow-ups and preserves the new snapshot',async()=>{
 let scope='old',visible='',reads=0;const requests:{scope:string;signal:AbortSignal;gate:ReturnType<typeof deferred>}[]=[];
 const queue=createRefreshQueue(async signal=>{
  const row={scope,signal,gate:deferred()};requests.push(row);reads++;await row.gate.promise;
  // This guard is also used after response.json() by the actual workspace.
  if(!signal.aborted)visible=row.scope;
 });
 const old=queue.refresh();await flush();queue.refresh(true);queue.cancel();scope='new';
 const current=queue.refresh();await flush();
 assert.equal(requests[0].signal.aborted,true);assert.equal(requests[1].signal.aborted,false);
 requests[1].gate.resolve();await current;assert.equal(visible,'new');
 requests[0].gate.resolve();await old;await flush();
 assert.equal(visible,'new');assert.equal(reads,2,'a cancelled scope must not perform its pending trailing read');
});

test('a fresh mutation read still runs when the older background GET fails',async()=>{
 const first=deferred();let count=0;
 const queue=createRefreshQueue(async()=>{if(++count===1){await first.promise;throw new Error('old network failure');}});
 const background=queue.refresh();await flush();const fresh=queue.refresh(true);first.resolve();
 await Promise.all([background,fresh]);assert.equal(count,2);
 await assert.rejects(createRefreshQueue(async()=>{throw new Error('fresh failure');}).refresh(),/fresh failure/);
});

test('completion polling never stacks requests during a slow response and stops after unmount',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const gates:ReturnType<typeof deferred>[]=[],errors:unknown[]=[];
 const stop=startCompletionPolling(async()=>{const gate=deferred();gates.push(gate);await gate.promise;},5000,error=>errors.push(error));
 assert.equal(gates.length,1);t.mock.timers.tick(60000);await flush();assert.equal(gates.length,1);
 gates[0].resolve();await flush();t.mock.timers.tick(4999);assert.equal(gates.length,1);
 t.mock.timers.tick(1);assert.equal(gates.length,2);
 stop();gates[1].resolve();await flush();t.mock.timers.tick(60000);await flush();
 assert.equal(gates.length,2);assert.deepEqual(errors,[]);
});
